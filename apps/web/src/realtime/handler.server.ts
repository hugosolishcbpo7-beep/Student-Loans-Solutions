import { defineRealtimeChannels, type RealtimeDefinition } from '@/lib/realtime.server';
import { getActiveSession, validateSessionHash } from '@/lib/auth-session.server';
import { pocketbaseAdmin } from '@/lib/pocketbase-client.server';
import type { RecordModel } from 'pocketbase';

const allowedCollections = new Set(['leads', 'agreements']);

/**
 * Existing CRM collections have a legacy admin-wide policy and no tenant fields.
 * Only active admins can join these rooms until company/campaign scope is migrated.
 */
export const realtime: RealtimeDefinition = defineRealtimeChannels({
  crm: {
    authorizeJoin: async (request, roomId) => {
      const resource = roomId.split(':')[1] || '';
      if (!allowedCollections.has(resource)) return null;
      const origin = String(request.headers.origin || '');
      const host = String(request.headers.host || '');
      if (!origin || !host) return null;
      const sessionRequest = new Request(origin + '/ws', {
        headers: { origin, host, cookie: String(request.headers.cookie || '') },
      });
      const active = await getActiveSession(sessionRequest);
      if (!active || String(active.user.role || '') !== 'admin') return null;
      return {
        userId: active.user.id,
        sessionHash: String(active.session.session_hash || ''),
        resource,
      };
    },
    validateClient: client => validateSessionHash(
      String(client.data.sessionHash || ''),
      String(client.data.userId || ''),
    ),
    onJoin: async (_room, client) => {
      const resource = String(client.data.resource || '');
      if (!allowedCollections.has(resource)) { client.close(4003, 'Unauthorized CRM channel'); return; }
      const unsubscribe = await pocketbaseAdmin.subscribe<RecordModel>(resource, event => {
        client.send({ type: 'record', collection: resource, action: event.action, id: event.record.id });
      });
      if (client.data.disconnected) {
        await unsubscribe();
        return;
      }
      client.data.unsubscribe = unsubscribe;
    },
    onLeave: async (_room, client) => {
      client.data.disconnected = true;
      const unsubscribe = client.data.unsubscribe;
      if (typeof unsubscribe === 'function') await (unsubscribe as () => Promise<void> | void)();
    },
    // Do not relay browser messages to other CRM subscribers.
    onMessage: () => undefined,
    limits: { maxClientsPerRoom: 50, maxMessagesPerSecond: 5 },
  },
}, { limits: { maxRooms: 20, maxConnectionsPerAddress: 10 } });
