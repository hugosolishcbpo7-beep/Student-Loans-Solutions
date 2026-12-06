import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, setActingTenant } from './api';
import { announceChange } from './live';

export interface Me {
  user: { id: string; email: string; display_name: string }; home_tenant_id: string | null; tenant_id: string | null;
  platform: boolean; mfa_verified: boolean; permissions: string[]; tenants: { id: string; name: string; slug: string; is_demo: boolean }[];
}
export type Quality = 'high' | 'low' | 'off';

interface Ctx {
  me: Me | null; loading: boolean; refresh: () => Promise<void>; logout: () => Promise<void>;
  tenantId: string | null; setTenantId: (id: string | null) => void;
  can: (p: string) => boolean;
  quality: Quality; setQuality: (q: Quality) => void; reducedMotion: boolean; setReducedMotion: (v: boolean) => void;
  branding: any; reloadBranding: () => void; events: any[]; onEvent: (fn: (e: any) => void) => () => void;
}
const C = createContext<Ctx>(null as any);
export const useApp = () => useContext(C);

const ls = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } } };

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [tenantId, setTenant] = useState<string | null>(ls.get('aeth.tenant') === 'platform' ? null : ls.get('aeth.tenant'));
  const prefersReduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [quality, setQ] = useState<Quality>((ls.get('aeth.quality') as Quality) ?? 'high');
  const [reducedMotion, setRM] = useState<boolean>(ls.get('aeth.rm') ? ls.get('aeth.rm') === '1' : prefersReduced);
  useEffect(() => { document.documentElement.classList.toggle('reduced-motion', reducedMotion); }, [reducedMotion]);
  const [branding, setBranding] = useState<any>({});
  const [events, setEvents] = useState<any[]>([]);
  const listeners = useRef(new Set<(e: any) => void>());

  const refresh = useCallback(async () => {
    try {
      const m = await api<Me>('/auth/me');
      setMe(m);
      if (!m.platform) { setTenant(m.home_tenant_id); setActingTenant(null); }
      else { const t = ls.get('aeth.tenant'); const valid = t === 'platform' ? null : m.tenants.find((x) => x.id === t)?.id ?? m.tenants.find((x) => !x.is_demo)?.id ?? null; setTenant(valid); setActingTenant(valid); }
    } catch { setMe(null); } finally { setLoading(false); }
  }, []);
  useEffect(() => { refresh(); const h = () => setMe(null); window.addEventListener('aeth:unauthorized', h); return () => window.removeEventListener('aeth:unauthorized', h); }, [refresh]);

  const setTenantId = (id: string | null) => { setTenant(id); setActingTenant(id); ls.set('aeth.tenant', id ?? 'platform'); setEvents([]); };
  const reloadBranding = useCallback(() => { const isStaff = !!me && (me.permissions.includes('*') || me.permissions.some((x) => !['portal.customer', 'bpo.client', 'academy.learn'].includes(x)));
    if (me?.mfa_verified && isStaff) api('/designer/effective/branding/default').then((r) => setBranding(r.effective)).catch(() => {}); }, [me, tenantId]);
  useEffect(() => { reloadBranding(); }, [reloadBranding]);
  useEffect(() => {
    const c = branding?.colors ?? {}; const root = document.documentElement.style;
    if (c.gold) root.setProperty('--gold', c.gold); if (c.cyan) root.setProperty('--cyan', c.cyan); if (c.blue) root.setProperty('--blue', c.blue);
    if (c.navy) root.setProperty('--navy', c.navy); if (c.background) root.setProperty('--bg', c.background);
    if (branding?.font_display) root.setProperty('--font-display', branding.font_display === 'system' ? 'system-ui' : `'${branding.font_display}', serif`);
    if (branding?.product_name) document.title = branding.product_name;
  }, [branding]);

  // Live events (SSE). Real server events only.
  useEffect(() => {
    if (!me?.mfa_verified) return;
    let es: EventSource | null = null;
    const staff = me.permissions.includes('*') || me.permissions.some((x) => !['portal.customer', 'bpo.client', 'academy.learn'].includes(x));
    if (staff && (!me.platform || !tenantId)) es = new EventSource('/api/events/stream');   // external portal users have no staff event stream
    else { // EventSource cannot send headers; platform users acting in a tenant poll the recent feed instead
      const seen = new Set<string>(); let first = true;
      const poll = () => api('/events/recent').then((list: any[]) => {
        setEvents(list.slice(0, 40));
        const fresh = list.filter((e) => !seen.has(e.id)); fresh.forEach((e) => seen.add(e.id));
        if (!first) [...fresh].reverse().forEach((e) => { listeners.current.forEach((fn) => fn(e)); announceChange(e); });   // whole-system sync
        first = false;
      }).catch(() => {});
      poll(); const t = setInterval(poll, 2000);
      return () => clearInterval(t);
    }
    es.onmessage = (m) => { const e = JSON.parse(m.data); setEvents((x) => [e, ...x].slice(0, 40)); listeners.current.forEach((fn) => fn(e)); announceChange(e); };
    return () => es?.close();
  }, [me, tenantId]);

  const value = useMemo<Ctx>(() => ({
    me, loading, refresh, tenantId, setTenantId,
    logout: async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); setMe(null); },
    can: (p) => !!me && (me.permissions.includes('*') || me.permissions.includes(p)),
    quality, setQuality: (q) => { setQ(q); ls.set('aeth.quality', q); }, reducedMotion, setReducedMotion: (v) => { setRM(v); ls.set('aeth.rm', v ? '1' : '0'); },
    branding, reloadBranding, events, onEvent: (fn) => { listeners.current.add(fn); return () => listeners.current.delete(fn); },
  }), [me, loading, refresh, tenantId, quality, reducedMotion, branding, reloadBranding, events]);
  return <C.Provider value={value}>{children}</C.Provider>;
}
