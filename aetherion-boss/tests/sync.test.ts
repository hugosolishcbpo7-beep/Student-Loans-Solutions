/** Whole-system sync: every committed change is announced on the tenant's live stream (so all open screens refresh);
 *  failed requests and reads announce nothing. Real PostgreSQL; synthetic TEST data only. */
import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import { getCtx, makeUser } from './helpers.js';
import { bus, type SystemEvent } from '../server/src/events/bus.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent;
beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; });

const capture = () => { const got: SystemEvent[] = []; const h = (e: SystemEvent) => { if (e.type === 'data.changed') got.push(e); }; bus.on('event', h); return { got, stop: () => bus.off('event', h) }; };

describe('Whole-system sync', () => {
  it('announces committed changes with the client they belong to; failed requests and reads are silent', async () => {
    const c = capture();
    try {
      const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Sync', last_name: `Test ${crypto.randomUUID().slice(0, 6)} (TEST)` }).expect(201)).body.lead.id;
      await admin.put(`/api/crm/clients/${lead}/service-info`).send({ family_size: 2 }).expect(200);
      const n = c.got.length;
      await admin.put(`/api/crm/clients/${lead}/service-info`).send({ family_size: 99 }).expect(400);      // refused → nothing announced
      await admin.get(`/api/crm/clients/${lead}/service-info`).expect(200);                                  // reads → nothing announced
      expect(c.got.length).toBe(n);
      const ev = c.got.find((e) => e.payload.route === 'PUT /crm/clients/:id/service-info')!;
      expect(ev).toMatchObject({ tenantId: ctx.holdingsId, payload: { area: 'crm', lead_id: lead } });
      expect(JSON.stringify(ev.payload)).not.toMatch(/family_size|"2"/);                                    // no record data on the stream
      // the change is already committed when it is announced: a read in reaction to the event sees it
      const seen = await new Promise<number>((resolve) => {
        const h = (e: SystemEvent) => { if (e.type === 'data.changed' && e.payload.lead_id === lead) { bus.off('event', h); admin.get(`/api/crm/clients/${lead}/service-info`).then((r) => resolve(r.body.family_size)); } };
        bus.on('event', h);
        void admin.put(`/api/crm/clients/${lead}/service-info`).send({ family_size: 5 }).then(() => undefined);
      });
      expect(seen).toBe(5);
    } finally { c.stop(); }
  });
});
