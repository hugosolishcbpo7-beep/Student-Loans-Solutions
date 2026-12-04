/**
 * Sun Studio Gateway — the ONE controlled connection between Aetherion BOSS and the existing Sun Studio.
 *
 * Aetherion does not run models, orchestrate agents, store AI memory or monitor the GPU. It asks Sun Studio:
 *   Helios       → task submission / status        (contract: POST {submit}, GET {task})
 *   AI Swarm     → agent discovery                 (GET {agents})
 *   CHRONOS      → memory query / write            (POST {memory_query}, POST {memory_write})
 *   Sol, AETHER CORE, SKY CITADEL, Mission Control → component status (GET {components})
 *
 * The paths below are the PROPOSED contract. They are configurable (var/sunstudio.json → "paths") so they can be
 * mapped onto the real interfaces found in D:\AI during integration step C1, without changing code.
 * Every outbound request carries the Sun Studio service secret (Bearer). Timeouts are short; if Sun Studio is
 * offline, Aetherion reports it and continues ordinary business operations.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from '../../config.js';

export interface GatewaySettings {
  url: string;                    // e.g. http://127.0.0.1:5050 (Mission Control) or the Helios service address
  service_token: string;          // shared secret Sun Studio expects from Aetherion
  callback_url: string;           // how Sun Studio agents reach Aetherion's integration endpoint
  paths: { health: string; components: string; agents: string; submit: string; task: string; memory_query: string; memory_write: string };
  timeout_ms: number;
}
const DEFAULT_PATHS: GatewaySettings['paths'] = {
  health: '/health', components: '/components', agents: '/agents', submit: '/helios/tasks', task: '/helios/tasks/{id}',
  memory_query: '/chronos/query', memory_write: '/chronos/write',
};
const FILE = path.join(ROOT, config.NODE_ENV === 'test' ? 'var/test-sunstudio.json' : 'var/sunstudio.json');

export function gatewaySettings(): GatewaySettings {
  let file: Partial<GatewaySettings> = {};
  try { file = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* not configured yet */ }
  return {
    url: file.url ?? process.env.SUNSTUDIO_URL ?? '',
    service_token: file.service_token ?? process.env.SUNSTUDIO_TOKEN ?? '',
    callback_url: file.callback_url ?? process.env.AETHERION_CALLBACK_URL ?? `http://127.0.0.1:${config.PORT}`,
    paths: { ...DEFAULT_PATHS, ...(file.paths ?? {}) },
    timeout_ms: file.timeout_ms ?? 4000,
  };
}
export function updateGatewaySettings(s: Partial<GatewaySettings>) {
  const cur = gatewaySettings();
  const next = { ...cur, ...s, paths: { ...cur.paths, ...(s.paths ?? {}) } };
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  return publicSettings();
}
export const publicSettings = () => { const s = gatewaySettings(); return { ...s, service_token: s.service_token ? '[set]' : '' }; };

export class SunStudioUnavailable extends Error {}

async function call(pathKey: keyof GatewaySettings['paths'], init: { method?: string; body?: unknown; id?: string } = {}): Promise<any> {
  const s = gatewaySettings();
  if (!s.url) throw new SunStudioUnavailable('Sun Studio gateway not configured (set the Sun Studio URL in Sun Studio settings)');
  const p = s.paths[pathKey].replace('{id}', encodeURIComponent(init.id ?? ''));
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), s.timeout_ms);
  try {
    const r = await fetch(s.url.replace(/\/$/, '') + p, {
      method: init.method ?? 'GET', signal: ctl.signal,
      headers: { 'content-type': 'application/json', ...(s.service_token ? { authorization: `Bearer ${s.service_token}` } : {}), 'x-aetherion-client': 'aetherion-boss/0.1' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await r.text();
    if (!r.ok) throw new SunStudioUnavailable(`Sun Studio ${p} → HTTP ${r.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
    return text ? JSON.parse(text) : {};
  } catch (e) {
    if (e instanceof SunStudioUnavailable) throw e;
    throw new SunStudioUnavailable(`Sun Studio unreachable at ${s.url}${p} (${(e as Error).name === 'AbortError' ? 'timeout' : (e as Error).message})`);
  } finally { clearTimeout(t); }
}

export type Reach = { state: 'online' | 'offline' | 'unconfigured'; detail: string; checked_at: string };

export async function sunStudioHealth(): Promise<Reach & { health?: unknown }> {
  const checked_at = new Date().toISOString();
  if (!gatewaySettings().url) return { state: 'unconfigured', detail: 'Sun Studio URL not set', checked_at };
  try { return { state: 'online', detail: 'reachable', health: await call('health'), checked_at }; }
  catch (e) { return { state: 'offline', detail: (e as Error).message, checked_at }; }
}

/** Component status as REPORTED BY Sun Studio. Aetherion never fabricates these values. */
export async function sunStudioComponents() {
  const IDS = [['phoenix', 'Phoenix'], ['helios', 'Helios'], ['sol', 'Sol'], ['aether_core', 'AETHER CORE'], ['chronos', 'CHRONOS'], ['sky_citadel', 'SKY CITADEL'], ['mission_control', 'Mission Control'], ['ai_swarm', 'AI Swarm']];
  let reported: any[] | null = null; let error: string | null = null;
  try { const r = await call('components'); reported = Array.isArray(r) ? r : r.components ?? []; }
  catch (e) { error = (e as Error).message; }
  return IDS.map(([key, name]) => {
    const rep = reported?.find((c) => c.key === key || c.name === name);
    return { key, name, source: 'sun_studio', status: rep?.status ?? (reported ? 'not_reported' : 'unreachable'), detail: rep?.detail ?? rep ?? error };
  });
}

export const discoverAgents = async (): Promise<{ key: string; name?: string; role?: string }[]> => { const r = await call('agents'); return Array.isArray(r) ? r : r.agents ?? []; };
export const submitToHelios = (body: unknown): Promise<{ task_id: string; status?: string }> => call('submit', { method: 'POST', body });
export const heliosTask = (id: string) => call('task', { id });
export const chronosQuery = (body: unknown) => call('memory_query', { method: 'POST', body });
export const chronosWrite = (body: unknown) => call('memory_write', { method: 'POST', body });

/** BOSS-specific process telemetry (Aetherion's own server). Not Sol — Sol monitors Sun Studio resources. */
export function bossProcessMetrics() {
  const m = process.memoryUsage();
  return { rss_mb: Math.round(m.rss / 2 ** 20), heap_used_mb: Math.round(m.heapUsed / 2 ** 20), uptime_s: Math.round(process.uptime()), node: process.version };
}
