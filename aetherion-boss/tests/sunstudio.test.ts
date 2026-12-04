/**
 * Integration boundary tests (Project C).
 * `stub` is a TEST-ONLY stand-in that speaks the proposed Sun Studio gateway contract (docs/SUNSTUDIO_INTEGRATION.md).
 * It plays Helios: accepts a task, calls back into Aetherion with the capability token, then posts a result.
 * It does not represent the real Sun Studio; the real installation (D:\AI) still has to be mapped in step C1.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { getCtx, makeUser, loginAs, OWNER } from './helpers.js';
import { updateGatewaySettings } from '../server/src/modules/sunstudio/gateway.js';
import { withPlatform } from '../server/src/db/pool.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let admin: Awaited<ReturnType<typeof makeUser>>['agent'];
let appServer: http.Server; let stub: http.Server; let stubUrl = ''; let appUrl = '';
const received: any[] = []; const callbacks: any[] = [];
const SERVICE_TOKEN = 'test-service-secret';

function startStub() {
  return http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', async () => {
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization !== `Bearer ${SERVICE_TOKEN}`) { res.statusCode = 401; return res.end('{}'); }
      if (req.url === '/health') return res.end(JSON.stringify({ ok: true }));
      if (req.url === '/components') return res.end(JSON.stringify([{ key: 'helios', status: 'active' }, { key: 'sol', status: 'active', detail: { gpu: 'stub' } }]));
      if (req.url === '/agents') return res.end(JSON.stringify([{ key: 'crm', name: 'CRM Agent' }, { key: 'finance', name: 'Finance Agent' }, { key: 'marketing', name: 'Marketing Agent' }, { key: 'BAD KEY' }]));
      if (req.url === '/chronos/query') return res.end(JSON.stringify({ echoed_tenant: JSON.parse(body).tenant_id, results: [] }));
      if (req.url === '/helios/tasks' && req.method === 'POST') {
        const t = JSON.parse(body); received.push(t);
        res.end(JSON.stringify({ task_id: `helios-${received.length}` }));
        // Behave like an agent: call the requested Aetherion tool, then report a result.
        const m = /TOOL:(\S+)(?: INPUT:(.*))?/.exec(t.instruction);
        setTimeout(async () => {
          const h = { 'content-type': 'application/json', authorization: `Bearer ${t.capability.token}` };
          let toolResult: any = null;
          if (m) {
            const r = await fetch(`${t.capability.tools_url}/${m[1]}`, { method: 'POST', headers: h, body: JSON.stringify({ input: m[2] ? JSON.parse(m[2]) : {} }) });
            toolResult = { status: r.status, body: await r.json() };
            callbacks.push({ task: t.aetherion_task_id, tool: m[1], ...toolResult });
          }
          if (!t.instruction.includes('NO_RESULT')) {
            await fetch(t.capability.result_url, { method: 'POST', headers: h, body: JSON.stringify({ status: 'succeeded', output: { answer: 'stub analysis', toolResult }, model: 'stub-model' }) });
          }
        }, 20);
        return;
      }
      res.statusCode = 404; res.end('{}');
    });
  });
}
const listen = (s: http.Server) => new Promise<string>((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
async function waitTask(id: string, until = (t: any) => ['succeeded', 'failed', 'unavailable', 'denied'].includes(t.status)) {
  for (let i = 0; i < 50; i++) { const t = (await admin.get('/api/sunstudio/tasks')).body.find((x: any) => x.id === id); if (t && until(t)) return t; await new Promise((r) => setTimeout(r, 40)); }
  throw new Error('task did not settle');
}

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  appServer = http.createServer(ctx.app); appUrl = await listen(appServer);
  stub = startStub(); stubUrl = await listen(stub);
});
afterAll(() => { appServer.close(); stub.close(); updateGatewaySettings({ url: '', service_token: '' }); });

describe('Sun Studio boundary — no duplicated AI inside Aetherion', () => {
  it('Aetherion has no agents, memory store or model runtime of its own', async () => {
    const c = await (await import('./helpers.js')).ownerClient();
    const tables = (await c.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows.map((r) => r.tablename);
    const grants = (await c.query(`SELECT count(*)::int n FROM sunstudio_agent_grants`)).rows[0].n;
    await c.end();
    expect(tables).not.toContain('chronos_memory');
    expect(tables).not.toContain('ai_agents');
    expect(grants).toBe(0);                                // nothing until discovered from Sun Studio
  });
  it('offline/unconfigured Sun Studio: reported honestly; business operations unaffected', async () => {
    updateGatewaySettings({ url: '', service_token: '' });
    const st = await admin.get('/api/sunstudio/status');
    expect(st.body.sunstudio.state).toBe('unconfigured');
    const comps = await admin.get('/api/sunstudio/components');
    expect(comps.body.every((c: any) => c.status === 'unreachable')).toBe(true);
    updateGatewaySettings({ url: 'http://127.0.0.1:1', service_token: SERVICE_TOKEN });
    expect((await admin.get('/api/sunstudio/status')).body.sunstudio.state).toBe('offline');
    expect((await admin.post('/api/crm/leads').send({ first_name: 'Works', last_name: 'Offline' })).status).toBe(201);
    const mc = await admin.get('/api/mission/overview');
    expect(mc.status).toBe(200);
    expect(mc.body.sunstudio.state).toBe('offline');
  });
  it('authenticated discovery: agents come from Sun Studio, receive default grants; malformed keys ignored', async () => {
    updateGatewaySettings({ url: stubUrl, service_token: SERVICE_TOKEN, callback_url: appUrl });
    expect((await admin.post('/api/sunstudio/agents/sync').send({})).status).toBe(403);      // platform only
    const owner = await loginAs(OWNER.email, OWNER.password);
    const s = await owner.post('/api/sunstudio/agents/sync').send({});
    expect(s.status).toBe(200);
    expect(s.body.map((a: any) => a.agent_key).sort()).toEqual(['crm', 'finance', 'marketing']);
    const comps = await admin.get('/api/sunstudio/components');
    expect(comps.body.find((c: any) => c.key === 'helios').status).toBe('active');
    expect(comps.body.find((c: any) => c.key === 'chronos').status).toBe('not_reported'); // never invented
  });
  it('request → Helios receives tenant/user context → agent calls Aetherion tool → result returns, all audited', async () => {
    await admin.post('/api/crm/leads').send({ first_name: 'Boundary', email: 'b@x.test', source: 'web' });
    const r = await admin.post('/api/sunstudio/requests').send({ agent: 'crm', instruction: 'Summarize. TOOL:crm.lead_summary' });
    expect(r.status).toBe(202);
    const sent = received.at(-1);
    expect(sent.context.tenant_id).toBe(ctx.holdingsId);
    expect(sent.aetherion_tools.map((t: any) => t.tool)).toEqual(expect.arrayContaining(['crm.lead_summary']));
    const t = await waitTask(r.body.id);
    expect(t.status).toBe('succeeded');
    expect(t.result_kind).toBe('ai_suggestion');           // AI output is labelled as a suggestion
    expect(t.result.toolResult.body.result_kind).toBe('verified_data');
    expect(t.result.toolResult.body.data.total_leads).toBeGreaterThan(0);
    const actions = await withPlatform(async (db) => (await db.query(`SELECT action FROM audit_log WHERE target_id = $1 ORDER BY seq`, [r.body.id])).rows.map((x) => x.action));
    expect(actions).toEqual(['ai.request.created', 'ai.request.submitted', 'ai.tool.succeeded', 'ai.result.succeeded']);
  });
  it('the capability token is single-task: reuse after completion is rejected', async () => {
    const token = received.at(-1).capability.token;
    const r = await fetch(`${appUrl}/api/integration/tools/crm.lead_summary`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{}' });
    expect(r.status).toBe(401);
    const none = await fetch(`${appUrl}/api/integration/context`);
    expect(none.status).toBe(401);
  });
  it('denies tools outside the agent grant', async () => {
    const r = await admin.post('/api/sunstudio/requests').send({ agent: 'marketing', instruction: 'TOOL:finance.ledger_balances' });
    const t = await waitTask(r.body.id);
    const cb = callbacks.find((c) => c.task === r.body.id);
    expect(cb.status).toBe(403);
    expect(t.tool_calls[0].outcome).toBe('denied');
  });
  it('agents never exceed the requesting user (staff lacks finance.read)', async () => {
    const { agent: staff } = await makeUser(ctx.holdingsId, 'staff');
    const r = await staff.post('/api/sunstudio/requests').send({ agent: 'finance', instruction: 'TOOL:finance.ledger_balances' });
    expect(received.at(-1).aetherion_tools).toEqual([]);   // not even offered
    await new Promise((x) => setTimeout(x, 200));
    expect(callbacks.find((c) => c.task === r.body.id).status).toBe(403);
  });
  it('agents without a grant cannot be invoked', async () => {
    const r = await admin.post('/api/sunstudio/requests').send({ agent: 'unknown_agent', instruction: 'x' });
    expect(r.status).toBe(403);
    expect(r.body.status).toBe('denied');
  });
  it('tenant scope: a token issued in tenant B cannot read tenant A data', async () => {
    const b = await makeUser(ctx.demoId, 'tenant_admin');
    const r = await b.agent.post('/api/sunstudio/requests').send({ agent: 'crm', instruction: 'TOOL:crm.find_leads INPUT:{"query":"Boundary"}' });
    await new Promise((x) => setTimeout(x, 250));
    const cb = callbacks.find((c) => c.task === r.body.id);
    expect(cb.status).toBe(200);
    expect(cb.body.data).toEqual([]);
  });
  it('tenant admins can narrow a grant; revocation applies to in-flight tokens', async () => {
    const g = await admin.put('/api/sunstudio/agents/crm/grant').send({ tools: ['crm.find_leads'] });
    expect(g.status).toBe(200);
    const r = await admin.post('/api/sunstudio/requests').send({ agent: 'crm', instruction: 'TOOL:crm.lead_summary' });
    await waitTask(r.body.id);
    expect(callbacks.find((c) => c.task === r.body.id).status).toBe(403);
    await admin.put('/api/sunstudio/agents/crm/grant').send({ tools: ['crm.lead_summary', 'crm.find_leads', 'tasks.create'] });
  });
  it('human approval: Finance Agent refund request waits for Phoenix authority, then executes', async () => {
    const pay = (await admin.post('/api/finance/payments').send({ reference: 'INV-AI-1', direction: 'inbound', amount_minor: 5000, currency: 'USD', counterparty: 'Client', idempotency_key: 'ai-refund-test-1' })).body.payment;
    for (const to of ['authorized', 'captured', 'settled']) await admin.post(`/api/finance/payments/${pay.id}/transition`).send({ to });
    const r = await admin.post('/api/sunstudio/requests').send({ agent: 'finance', instruction: `TOOL:finance.refund_request INPUT:{"payment_id":"${pay.id}","reason":"customer request"}` });
    await waitTask(r.body.id);
    const cb = callbacks.find((c) => c.task === r.body.id);
    expect(cb.body.result_kind).toBe('pending_approval');
    let p = (await admin.get('/api/finance/payments')).body.find((x: any) => x.id === pay.id);
    expect(p.state).toBe('settled');                       // nothing happened without a human
    const { agent: staff } = await makeUser(ctx.holdingsId, 'staff');
    expect((await staff.post(`/api/approvals/${cb.body.approval_id}/decide`).send({ decision: 'approved' })).status).toBe(403);
    expect((await admin.post(`/api/approvals/${cb.body.approval_id}/decide`).send({ decision: 'approved' })).status).toBe(200);
    p = (await admin.get('/api/finance/payments')).body.find((x: any) => x.id === pay.id);
    expect(p.state).toBe('refunded');
  });
  it('CHRONOS memory access goes to Sun Studio with tenant context', async () => {
    const r = await admin.post('/api/sunstudio/memory/query').send({ query: 'office hours' });
    expect(r.body.echoed_tenant).toBe(ctx.holdingsId);
    updateGatewaySettings({ url: 'http://127.0.0.1:1' });
    expect((await admin.post('/api/sunstudio/memory/query').send({ query: 'x' })).status).toBe(503);
  });
  it('Sun Studio offline at submission → task marked unavailable and its token revoked', async () => {
    const r = await admin.post('/api/sunstudio/requests').send({ agent: 'crm', instruction: 'TOOL:crm.lead_summary' });
    expect(r.status).toBe(503);
    expect(r.body.status).toBe('unavailable');
    const revoked = await withPlatform(async (db) => (await db.query(`SELECT revoked_at FROM integration_tokens WHERE ai_task_id = $1`, [r.body.id])).rows[0].revoked_at);
    expect(revoked).not.toBeNull();
  });
});
