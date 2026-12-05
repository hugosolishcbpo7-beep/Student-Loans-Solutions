/**
 * Resilience and realtime — real PostgreSQL, real server process, real network; no mocks.
 *
 * Outage: the real Aetherion server (server/src/index.ts) runs as a separate process whose runtime database
 * connection goes through a TCP relay controlled by this test. Cutting the relay drops every live PostgreSQL
 * connection exactly as a database restart or network failure would. The server must stay up, report the outage
 * (health 503), refuse work with a structured error instead of hanging, and recover on its own when PostgreSQL
 * is reachable again.
 *
 * Realtime: the tenant-scoped Server-Sent Events stream delivers a committed action to the same tenant only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { getCtx, makeUser, PW } from './helpers.js';
import { buildApp } from '../server/src/app.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); });

/** TCP relay to PostgreSQL that the test can cut (outage) and restore (recovery) on the same port. */
class Relay {
  private server: net.Server | null = null; private sockets = new Set<net.Socket>();
  constructor(readonly port: number, private target: { host: string; port: number }) {}
  up() {
    return new Promise<void>((resolve) => {
      this.server = net.createServer((client) => {
        const upstream = net.connect(this.target.port, this.target.host);
        for (const s of [client, upstream]) { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); s.on('error', () => {}); }
        client.pipe(upstream); upstream.pipe(client);
        client.on('close', () => upstream.destroy()); upstream.on('close', () => client.destroy());
      }).listen(this.port, '127.0.0.1', () => resolve());
    });
  }
  down() {
    return new Promise<void>((resolve) => { for (const s of this.sockets) s.destroy(); this.sockets.clear(); if (this.server) this.server.close(() => resolve()); else resolve(); this.server = null; });
  }
}

async function waitFor<T>(fn: () => Promise<T | null>, ms: number): Promise<T> {
  const end = Date.now() + ms; let last: unknown;
  while (Date.now() < end) { try { const v = await fn(); if (v !== null) return v; } catch (e) { last = e; } await sleep(250); }
  throw new Error(`timed out${last ? `: ${(last as Error).message}` : ''}`);
}

describe('PostgreSQL outage and recovery (real server process)', () => {
  let child: ChildProcess; let relay: Relay; let base: string; let log = ''; let email: string;

  beforeAll(async () => {
    const ctx = await getCtx(); // migrations, keys and seed exist before the server process starts
    ({ email } = await makeUser(ctx.holdingsId, 'tenant_admin'));
    const appUrl = new URL(process.env.TEST_DATABASE_APP_URL!);
    relay = new Relay(await freePort(), { host: appUrl.hostname, port: Number(appUrl.port || 5432) });
    await relay.up();
    const relayed = new URL(appUrl.href); relayed.hostname = '127.0.0.1'; relayed.port = String(relay.port);
    const port = await freePort(); base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
      cwd: ROOT, env: { ...process.env, NODE_ENV: 'test', PORT: String(port), TEST_DATABASE_APP_URL: relayed.href }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout!.on('data', (d) => (log += d)); child.stderr!.on('data', (d) => (log += d));
    await waitFor(async () => ((await fetch(`${base}/api/health`)).status === 200 ? true : null), 45_000).catch((e) => { throw new Error(`${e.message}\n${log}`); });
  }, 60_000);

  afterAll(async () => { child?.kill(); await relay?.down(); });

  const login = () => fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }), signal: AbortSignal.timeout(15_000) });

  it('serves normally, survives losing every database connection, reports the outage, and recovers on its own', async () => {
    // Normal operation through the relay: health and a real sign-in, which leaves idle pooled connections open.
    expect((await login()).status).toBe(200);
    const ok = await (await fetch(`${base}/api/health`)).json();
    expect(ok.database.ok).toBe(true);

    // Outage: every live PostgreSQL connection is cut and new ones are refused.
    await relay.down();
    await sleep(1_000);
    expect(child.exitCode, `server process exited during the outage:\n${log}`).toBeNull();

    const h = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(15_000) });
    expect(h.status).toBe(503);
    const hb = await h.json();
    expect(hb.status).toBe('degraded');
    expect(hb.database.ok).toBe(false);

    // Work is refused promptly with a structured error, not a hang and not a crash.
    const l = await login();
    expect(l.status).toBeGreaterThanOrEqual(500);
    const lb = await l.json();
    expect(lb.error).toBeTruthy();
    expect(JSON.stringify(lb)).not.toMatch(/password|postgres:\/\//i);
    expect(child.exitCode).toBeNull();

    // Recovery: PostgreSQL reachable again → the same process serves again without a restart.
    await relay.up();
    await waitFor(async () => ((await fetch(`${base}/api/health`)).status === 200 ? true : null), 20_000);
    expect((await login()).status).toBe(200);
    expect(child.exitCode).toBeNull();
  }, 60_000);
});

describe('Realtime events (Server-Sent Events over real HTTP)', () => {
  let server: http.Server; let base: string;
  beforeAll(async () => { await getCtx(); server = buildApp().listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`; });
  afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

  async function session(tenantId: string) {
    const { email } = await makeUser(tenantId, 'tenant_admin');
    const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
    expect(r.status).toBe(200);
    return (r.headers.get('set-cookie') ?? '').split(';')[0];
  }

  it('a committed action reaches subscribers of the same tenant only', async () => {
    const ctx = await getCtx();
    const [mine, other] = [await session(ctx.holdingsId), await session(ctx.demoId)];
    const received: Record<string, string> = { mine: '', other: '' };
    const ac = new AbortController();
    const listen = async (cookie: string, key: 'mine' | 'other') => {
      const res = await fetch(`${base}/api/events/stream`, { headers: { cookie }, signal: ac.signal });
      expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
      const reader = res.body!.getReader(); const dec = new TextDecoder();
      (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; received[key] += dec.decode(value); } } catch { /* aborted */ } })();
    };
    await listen(mine, 'mine'); await listen(other, 'other');

    const marker = `rt-${crypto.randomUUID().slice(0, 8)}`;
    const c = await fetch(`${base}/api/crm/leads`, { method: 'POST', headers: { cookie: mine, 'content-type': 'application/json' }, body: JSON.stringify({ first_name: 'Realtime', last_name: 'Check', source: marker }) });
    expect(c.status).toBe(201);

    await waitFor(async () => (received.mine.includes(marker) ? true : null), 5_000);
    const ev = JSON.parse(received.mine.split('\n').find((l) => l.startsWith('data:') && l.includes(marker))!.slice(5));
    expect(ev.type).toBe('lead.created');
    expect(ev.tenantId).toBe(ctx.holdingsId);
    await sleep(300);
    expect(received.other).not.toContain(marker); // another tenant never sees it
    ac.abort();
  });
});
