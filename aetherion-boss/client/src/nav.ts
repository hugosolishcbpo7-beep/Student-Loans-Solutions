/** Built-in sidebar tabs and the System Designer "Tabs" customization applied on top of them. */
export type NavItem = { to: string; label: string; perm?: string; tenant?: boolean };
export type NavGroup = { group: string; items: NavItem[] };
export type TabSetting = { path: string; label?: string; hidden?: boolean; group?: string; order?: number };

export const NAV: NavGroup[] = [
  { group: 'Command', items: [{ to: '/', label: 'Mission Control' }, { to: '/my', label: 'My Workspace', perm: 'portal.employee', tenant: true }, { to: '/tenants', label: 'Tenants & Businesses' }, { to: '/portfolio', label: 'Portfolio & Entities', perm: 'tenant.manage', tenant: true }, { to: '/approvals', label: 'Approvals', tenant: true }] },
  { group: 'Business', items: [{ to: '/crm', label: 'CRM', perm: 'crm.read', tenant: true }, { to: '/cases', label: 'Applications & Cases', perm: 'cases.read', tenant: true }, { to: '/marketing', label: 'Marketing', perm: 'crm.read', tenant: true }, { to: '/tasks', label: 'Tasks', perm: 'tasks.read', tenant: true }, { to: '/portal-inbox', label: 'Client Portal Inbox', perm: 'portal.manage', tenant: true }, { to: '/agreements', label: 'Agreement Center', perm: 'agreements.read', tenant: true }, { to: '/documents', label: 'Documents', perm: 'docs.read', tenant: true }, { to: '/finance', label: 'Finance', perm: 'finance.read', tenant: true }, { to: '/invoices', label: 'Invoices & Bills', perm: 'finance.read', tenant: true }] },
  { group: 'Operations', items: [{ to: '/workforce', label: 'Workforce Assurance', perm: 'workforce.read', tenant: true }, { to: '/bpo', label: 'BPO Operations', perm: 'bpo.read', tenant: true }, { to: '/academy', label: 'MCA Academy', perm: 'academy.learn', tenant: true }] },
  { group: 'Platform', items: [{ to: '/designer', label: 'System Designer', perm: 'designer.read' }, { to: '/sun-studio', label: 'Sun Studio' }, { to: '/sentinel', label: 'Sentinel', perm: 'sentinel.read' }] },
];

/** Applies tab settings: rename, move to another (or new) group, reorder, hide; settings for unknown paths add links
 *  (e.g. to a custom module at /records/:entity). Hiding only changes the menu — the server still enforces permissions. */
export function applyTabs(settings: TabSetting[] | undefined): NavGroup[] {
  if (!settings?.length) return NAV;
  const by = new Map(settings.map((s) => [s.path, s]));
  const groups = new Map<string, (NavItem & { order: number })[]>();
  const put = (g: string, i: NavItem & { order: number }) => { if (!groups.has(g)) groups.set(g, []); groups.get(g)!.push(i); };
  NAV.forEach((g) => groups.set(g.group, []));
  NAV.forEach((g, gi) => g.items.forEach((item, ii) => {
    const s = by.get(item.to);
    if (s?.hidden && item.to !== '/designer') return;
    put(s?.group ?? g.group, { ...item, label: s?.label ?? item.label, order: s?.order ?? gi * 100 + ii });
  }));
  const known = new Set(NAV.flatMap((g) => g.items.map((i) => i.to)));
  settings.filter((s) => !known.has(s.path) && !s.hidden).forEach((s, i) => put(s.group ?? 'Custom', { to: s.path, label: s.label ?? s.path, tenant: true, order: s.order ?? 900 + i }));
  return [...groups.entries()].filter(([, items]) => items.length).map(([group, items]) => ({ group, items: items.sort((a, b) => a.order - b.order) }));
}
