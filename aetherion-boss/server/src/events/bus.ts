/**
 * Internal event processing. Every event is produced by a real, committed system action
 * (lead created, workflow finished, AI task executed, payment state change, security event).
 * The 3D environment subscribes through a tenant-scoped Server-Sent Events stream.
 */
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';

export interface SystemEvent {
  id: string;
  at: string;
  tenantId: string | null;
  type: string;
  payload: Record<string, unknown>;
}

class Bus extends EventEmitter {
  private recent: SystemEvent[] = [];
  publish(e: Omit<SystemEvent, 'id' | 'at'>) {
    const ev: SystemEvent = { ...e, id: crypto.randomUUID(), at: new Date().toISOString() };
    this.recent.push(ev);
    if (this.recent.length > 500) this.recent.shift();
    this.emit('event', ev);
    return ev;
  }
  /** Events visible to a principal: their tenant only, or everything for platform scope. */
  recentFor(tenantId: string | null, platform: boolean, limit = 50) {
    return this.recent.filter((e) => (platform && !tenantId) || e.tenantId === tenantId).slice(-limit).reverse();
  }
}
export const bus = new Bus();
bus.setMaxListeners(500);
