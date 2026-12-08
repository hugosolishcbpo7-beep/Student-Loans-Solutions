/**
 * Global command palette (Ctrl/⌘+K) — navigation, quick actions and live record search (leads), all permission-aware —
 * plus the notification centre (pending approvals, SLA breaches, security events) from real data.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, when } from '../api';
import { useApp } from '../state';
import { liveSync } from '../live';
import { Badge } from './ui';

export interface NavEntry { to: string; label: string; group: string }

export function CommandPalette({ entries }: { entries: NavEntry[] }) {
  const [open, setOpen] = useState(false); const [q, setQ] = useState(''); const [i, setI] = useState(0);
  const [leads, setLeads] = useState<any[]>([]); const [cases, setCases] = useState<any[]>([]); const [accounts, setAccounts] = useState<any[]>([]); const nav = useNavigate(); const { tenantId, can } = useApp(); const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o); } if (e.key === 'Escape') setOpen(false); };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey); window.addEventListener('aeth:palette', onOpen);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('aeth:palette', onOpen); };
  }, []);
  useEffect(() => { if (open) { setQ(''); setI(0); } }, [open]);
  useEffect(() => {
    if (!open || q.trim().length < 2 || !tenantId) { setLeads([]); setCases([]); setAccounts([]); return; }
    const term = encodeURIComponent(q.trim());
    const t = setTimeout(() => {
      if (can('crm.read')) { api(`/crm/leads?q=${term}&limit=6`).then(setLeads).catch(() => setLeads([])); api(`/crm/accounts?q=${term}`).then((r) => setAccounts(r.slice(0, 4))).catch(() => setAccounts([])); }
      if (can('cases.read')) api(`/cases?q=${term}`).then((r) => setCases(r.slice(0, 5))).catch(() => setCases([]));
    }, 180);
    return () => clearTimeout(t);
  }, [q, open, tenantId]);  
  const actions = useMemo(() => [
    { label: 'New lead', to: '/crm', group: 'Quick action', perm: 'crm.write' },
    { label: 'Prepare an agreement', to: '/agreements', group: 'Quick action', perm: 'agreements.send' },
    { label: 'Schedule a shift', to: '/workforce', group: 'Quick action', perm: 'workforce.manage' },
    { label: 'Review approvals', to: '/approvals', group: 'Quick action' },
    { label: 'Run & verify a backup', to: '/sentinel', group: 'Quick action', perm: 'backup.manage' },
  ].filter((a) => !a.perm || can(a.perm)), [can]);
  const s = q.trim().toLowerCase();
  const items = [
    ...cases.map((c) => ({ label: `${c.case_number} — ${c.title}`, sub: `Application · ${c.status.replace(/_/g, ' ')}`, to: `/cases?case=${c.id}`, group: 'Applications' })),
    ...leads.map((l) => ({ label: `${l.first_name} ${l.last_name}`.trim(), sub: `${l.email ?? ''} · ${l.status}${l.business_name ? ` · ${l.business_name}` : ''}`, to: `/crm?lead=${l.id}`, group: 'Leads' })),
    ...accounts.map((a) => ({ label: a.name, sub: `Account · ${a.contacts} contact(s)`, to: '/crm', group: 'Accounts' })),
    ...[...actions, ...entries].filter((e) => !s || e.label.toLowerCase().includes(s) || e.group.toLowerCase().includes(s)).map((e) => ({ ...e, sub: e.group })),
  ].slice(0, 14);
  const go = (to: string) => { setOpen(false); nav(to); };
  if (!open) return null;
  return (
    <div className="palette-backdrop" onClick={() => setOpen(false)}>
      <div className="palette" role="dialog" aria-label="Search and quick actions" onClick={(e) => e.stopPropagation()}>
        <input ref={input} autoFocus value={q} placeholder="Search applications, leads, accounts, workspaces and actions…" aria-label="Search"
          onChange={(e) => { setQ(e.target.value); setI(0); }}
          onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(items.length - 1, x + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(0, x - 1)); } if (e.key === 'Enter' && items[i]) go(items[i].to); }} />
        <ul role="listbox">{items.map((it, j) => <li key={`${it.group}-${it.to}-${j}`} role="option" aria-selected={j === i} className={j === i ? 'active' : ''} onMouseEnter={() => setI(j)} onClick={() => go(it.to)}>
          <span>{it.label}</span><small>{it.sub}</small></li>)}
          {items.length === 0 && <li className="empty">No matches.</li>}</ul>
        <footer><kbd>↑</kbd><kbd>↓</kbd> navigate · <kbd>Enter</kbd> open · <kbd>Esc</kbd> close</footer>
      </div>
    </div>
  );
}

export function NotificationBell() {
  const { tenantId, me, events, can } = useApp(); const nav = useNavigate();
  const [open, setOpen] = useState(false); const [data, setData] = useState<any>(null);
  const [sig, setSig] = useState<any>(undefined); const [esign, setEsign] = useState<any[]>([]);
  // each source loads on its own, so one unavailable source never empties the bell
  const loadEsign = () => {
    if (can('agreements.send')) api('/auth/signature').then(setSig).catch(() => setSig(undefined));
    if (can('agreements.read')) api<any[]>('/agreements/notifications').then(setEsign).catch(() => setEsign([]));
  };
  // alerts this user opened or marked as read (stored per user, so the count matches on every device)
  const [reads, setReads] = useState<Set<string>>(new Set());
  const loadReads = () => api<string[]>('/auth/notification-reads').then((k) => setReads(new Set(k))).catch(() => undefined);
  const markRead = (keys: string[]) => {
    const fresh = keys.filter((k) => !reads.has(k)); if (!fresh.length) return;
    setReads((r) => new Set([...r, ...fresh]));
    api('/auth/notification-reads', { method: 'POST', body: { keys: fresh.slice(0, 200) } }).catch(() => loadReads());
  };
  const load = () => { api('/mission/executive').then(setData).catch(() => setData(null)); loadEsign(); loadReads(); };
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [tenantId, me?.user.id]);
  useEffect(() => { if (events[0]?.type?.startsWith('security') || events[0]?.type?.startsWith('approval')) load(); }, [events[0]?.id]);
  // e-sign news (client opened / completed / declined, signature adopted) arrives with the whole-system sync, already debounced
  useEffect(() => { const h = () => loadEsign(); liveSync.addEventListener('change', h); return () => liveSync.removeEventListener('change', h); }, [tenantId, me?.user.id]);
  const ESIGN: Record<string, [string, string]> = { completed: ['ok', 'Completed — the client signed'], declined: ['bad', 'Declined by the client'], opened: ['blue', 'The client opened it and is signing'] };
  const items = [
    // only the client signs: the agent's adopted signature (automatic) must be in place before agreements can be sent
    ...(sig !== undefined && !(sig?.signature_image && sig?.auto_sign) ? [{ tone: 'bad', kind: 'Action needed', to: '/account#my-signature', key: `sig:${sig?.signature_image ? 'auto' : 'adopt'}`,
      text: sig?.signature_image ? 'Turn on "Apply my signature automatically" so your signature is placed on every service agreement you send.' : 'Adopt your signature: it is placed automatically on every service agreement you send, so the client only signs their part.' }] : []),
    ...esign.filter((e) => ESIGN[e.kind]).map((e) => ({ tone: ESIGN[e.kind][0], kind: 'E-sign', key: `esign:${e.id}:${e.kind}`, text: `${ESIGN[e.kind][1]}: ${e.title}`, at: e.at, to: e.lead_id ? `/crm/clients/${e.lead_id}?tab=docs` : '/agreements' })),
    ...(data ? [
      ...data.approvals.map((a: any) => ({ tone: 'warn', kind: 'Approval', key: `approval:${a.id}`, text: a.summary, at: a.created_at, to: `/approvals?focus=${a.id}` })),
      ...(data.bpo.breached ? [{ tone: 'bad', kind: 'SLA', key: `sla:${data.bpo.breached}`, text: `${data.bpo.breached} BPO item(s) past their SLA`, to: '/bpo' }] : []),
      ...(data.sec.critical_24h ? [{ tone: 'bad', kind: 'Security', key: `sec:${data.sec.critical_24h}`, text: `${data.sec.critical_24h} critical security event(s) in 24 h`, to: '/sentinel' }] : []),
      ...data.posture.controls.filter((c: any) => c.ok === false).map((c: any) => ({ tone: 'warn', kind: 'Sentinel', key: `sentinel:${c.label}:${c.detail}`.slice(0, 300), text: `${c.label}: ${c.detail}`, to: '/sentinel' })),
    ] : []),
  ];
  const unread = items.filter((n) => !reads.has(n.key));
  if (!me) return null;
  return (
    <div className="bell-wrap">
      <button className="bell" aria-label={`Notifications (${unread.length} unread)`} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path d="M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6zm0 18a2.5 2.5 0 0 0 2.4-2h-4.8A2.5 2.5 0 0 0 12 21z" fill="currentColor" /></svg>
        {unread.length > 0 && <span className="bell-count">{unread.length}</span>}
      </button>
      {open && <div className="bell-menu" role="menu">
        <header className="bell-head">Notifications{unread.length > 0 && <button className="bell-markall" onClick={() => markRead(unread.map((n) => n.key))}>Mark all as read</button>}</header>
        {items.length === 0 ? <p className="muted small">All clear — nothing needs your attention.</p> : items.map((n: any, j: number) =>
          <button key={j} role="menuitem" className={`bell-item${reads.has(n.key) ? ' read' : ''}`} onClick={() => { markRead([n.key]); setOpen(false); nav(n.to); }}><Badge tone={n.tone}>{n.kind}</Badge><span>{n.text}</span>{n.at && <time>{when(n.at)}</time>}</button>)}
      </div>}
    </div>
  );
}
