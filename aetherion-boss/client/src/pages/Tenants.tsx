import { useState } from 'react';
import { api, when } from '../api';
import { useApp } from '../state';
import { Badge, ErrorNote, Field, PageHeader, Panel, useLoad } from '../components/ui';

export default function Tenants() {
  const { me, can, tenantId, refresh } = useApp();
  const tenants = useLoad(() => (me?.platform && !tenantId ? api('/platform/tenants') : Promise.resolve(null)), [tenantId]);
  const structure = useLoad(() => (tenantId ? api('/tenant/structure') : Promise.resolve(null)), [tenantId]);
  const users = useLoad(() => (tenantId && can('users.manage') ? api('/tenant/users') : Promise.resolve([])), [tenantId]);
  const roles = useLoad(() => (tenantId && can('users.manage') ? api('/tenant/roles') : Promise.resolve([])), [tenantId]);
  const [err, setErr] = useState<unknown>(null);
  const [nt, setNt] = useState({ slug: '', name: '', is_demo: false, email: '', display_name: '', password: '' });
  const [nb, setNb] = useState({ slug: '', name: '', vertical: '', disclosures: '' });
  const [nu, setNu] = useState({ email: '', display_name: '', password: '', role_key: 'staff', phone: '', mfa_required: true });
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); } catch (e) { setErr(e); } };
  return (
    <div>
      <PageHeader glyph="network" title={tenantId ? 'Tenant structure' : 'Tenants'} subtitle={tenantId ? 'Businesses, departments, teams, users and roles' : 'Platform administration · Solis Software Development'} />
      <ErrorNote error={err} />
      {tenants.data && <>
        <Panel title="All tenants">
          <table className="table"><thead><tr><th>Tenant</th><th>Status</th><th>Businesses</th><th>Users</th><th>Leads</th><th>Created</th></tr></thead>
            <tbody>{tenants.data.map((t: any) => <tr key={t.id}><td>{t.name} {t.is_demo && <Badge tone="warn">DEMO</Badge>}<br /><small className="muted">{t.slug}</small></td><td>{t.status}</td><td>{t.businesses}</td><td>{t.users}</td><td>{t.leads}</td><td>{when(t.created_at)}</td></tr>)}</tbody></table>
        </Panel>
        <Panel title="Create tenant">
          <div className="form-grid">
            <Field label="Slug"><input value={nt.slug} onChange={(e) => setNt({ ...nt, slug: e.target.value })} /></Field>
            <Field label="Name"><input value={nt.name} onChange={(e) => setNt({ ...nt, name: e.target.value })} /></Field>
            <Field label="Admin email"><input value={nt.email} onChange={(e) => setNt({ ...nt, email: e.target.value })} /></Field>
            <Field label="Admin name"><input value={nt.display_name} onChange={(e) => setNt({ ...nt, display_name: e.target.value })} /></Field>
            <Field label="Admin password (12+)"><input type="password" value={nt.password} onChange={(e) => setNt({ ...nt, password: e.target.value })} /></Field>
            <label className="check"><input type="checkbox" checked={nt.is_demo} onChange={(e) => setNt({ ...nt, is_demo: e.target.checked })} /> Demonstration tenant</label>
          </div>
          <button className="btn btn-gold" disabled={!/^[a-z0-9-]{2,60}$/.test(nt.slug) || nt.name.length < 2 || !/^\S+@\S+\.\S+$/.test(nt.email) || !nt.display_name || nt.password.length < 12} title="Slug (a-z, 0-9, -), name, administrator e-mail, name and a 12+ character password are required" onClick={() => run(async () => { await api('/platform/tenants', { body: { slug: nt.slug, name: nt.name, is_demo: nt.is_demo, admin: { email: nt.email, display_name: nt.display_name, password: nt.password } } }); tenants.reload(); refresh(); })}>Create tenant</button>
        </Panel>
      </>}
      {structure.data && <>
        <Panel title={`Businesses · ${structure.data.tenant?.name}`}>
          <table className="table"><thead><tr><th>Business</th><th>Vertical</th><th>Disclosures</th></tr></thead>
            <tbody>{structure.data.businesses.map((b: any) => <tr key={b.id}><td>{b.name}</td><td>{b.vertical}</td><td><small>{b.disclosures}</small></td></tr>)}</tbody></table>
          {can('tenant.manage') && <div className="row wrap">
            <input placeholder="slug" value={nb.slug} onChange={(e) => setNb({ ...nb, slug: e.target.value })} /><input placeholder="Name" value={nb.name} onChange={(e) => setNb({ ...nb, name: e.target.value })} />
            <input placeholder="Vertical" value={nb.vertical} onChange={(e) => setNb({ ...nb, vertical: e.target.value })} /><input placeholder="Disclosures (optional)" value={nb.disclosures} onChange={(e) => setNb({ ...nb, disclosures: e.target.value })} />
            <button className="btn btn-gold" disabled={!/^[a-z0-9-]{2,60}$/.test(nb.slug) || nb.name.length < 2 || !nb.vertical} title="Slug (a-z, 0-9, -), name and vertical are required" onClick={() => run(async () => { await api('/tenant/businesses', { body: { ...nb, disclosures: nb.disclosures || undefined } }); setNb({ slug: '', name: '', vertical: '', disclosures: '' }); structure.reload(); })}>Add business</button></div>}
        </Panel>
        {can('tenant.manage') && <IntakeKeys businesses={structure.data.businesses} />}
        {can('users.manage') && <div className="grid-2">
          <Panel title="Users">
            <table className="table compact"><tbody>{users.data?.map((u: any) => <tr key={u.id}><td>{u.display_name}<br /><small className="muted">{u.email}</small></td><td>{u.roles.join(', ')}</td><td>{u.mfa_required && <Badge tone="cyan">PIN</Badge>}</td></tr>)}</tbody></table>
            <div className="form-grid">
              <input placeholder="Email" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} /><input placeholder="Name" value={nu.display_name} onChange={(e) => setNu({ ...nu, display_name: e.target.value })} />
              <input placeholder="Phone (for SMS PIN)" value={nu.phone} onChange={(e) => setNu({ ...nu, phone: e.target.value })} /><input type="password" placeholder="Password (12+)" value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} />
              <select aria-label="Role" value={nu.role_key} onChange={(e) => setNu({ ...nu, role_key: e.target.value })}>{roles.data?.map((r: any) => <option key={r.key} value={r.key}>{r.name}</option>)}</select>
              <label className="check"><input type="checkbox" checked={nu.mfa_required} onChange={(e) => setNu({ ...nu, mfa_required: e.target.checked })} /> Require PIN</label>
            </div>
            <button className="btn btn-gold" disabled={!/^\S+@\S+\.\S+$/.test(nu.email) || !nu.display_name || nu.password.length < 12 || !nu.role_key} title="E-mail, name, role and a 12+ character password are required" onClick={() => run(async () => { await api('/tenant/users', { body: { ...nu, phone: nu.phone || undefined } }); users.reload(); })}>Add user</button>
          </Panel>
          <RolesPanel roles={roles.data ?? []} onSaved={roles.reload} setErr={setErr} />
        </div>}
      </>}
    </div>
  );
}

function RolesPanel({ roles, onSaved, setErr }: { roles: any[]; onSaved: () => void; setErr: (e: unknown) => void }) {
  const perms = useLoad(() => api('/platform/permissions'));
  const [r, setR] = useState({ key: '', name: '', permissions: [] as string[] });
  return <Panel title="Roles & permissions (Permission Designer)">
    <table className="table compact"><tbody>{roles.map((x) => <tr key={x.id}><td><b>{x.name}</b>{x.is_system && <Badge>system</Badge>}</td><td><small>{x.permissions.join(', ')}</small></td></tr>)}</tbody></table>
    <div className="row wrap"><input placeholder="role_key" value={r.key} onChange={(e) => setR({ ...r, key: e.target.value })} /><input placeholder="Role name" value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} /></div>
    <div className="perm-grid">{Object.entries(perms.data?.permissions ?? {}).filter(([k]) => k !== 'platform.admin').map(([k, d]) => <label key={k} className="check" title={d as string}><input type="checkbox" checked={r.permissions.includes(k)} onChange={(e) => setR({ ...r, permissions: e.target.checked ? [...r.permissions, k] : r.permissions.filter((x) => x !== k) })} />{k}</label>)}</div>
    <button className="btn btn-gold" disabled={!/^[a-z][a-z0-9_]{1,40}$/.test(r.key) || r.name.length < 2 || !r.permissions.length} title="Key (lowercase), name and at least one permission are required" onClick={async () => { setErr(null); try { await api('/tenant/roles', { body: r }); setR({ key: '', name: '', permissions: [] }); onSaved(); } catch (e) { setErr(e); } }}>Create role</button>
    <p className="muted small">Enforced on the server. You cannot grant permissions you do not hold, and platform permissions cannot be granted by a tenant.</p>
  </Panel>;
}

/** Website intake keys: let a business's website send inquiries into the CRM (first-party; replaces PocketBase). */
const INTAKE_FILE_TYPES: [string, string][] = [['student_loan', 'Student Loan'], ['debt_validation', 'Debt Validation'], ['debt_settlement', 'Debt Settlement'], ['mca_financing', 'MCA Financing'], ['mca_debt_resolution', 'MCA Debt Resolution'], ['general', 'General']];
function IntakeKeys({ businesses }: { businesses: any[] }) {
  const keys = useLoad(() => api('/tenant/intake-keys'));
  const [f, setF] = useState({ business_id: businesses[0]?.id ?? '', label: '', file_type: 'student_loan' });
  const [created, setCreated] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); keys.reload(); } catch (e) { setErr(e); } };
  return <Panel title="Website intake">
    <p className="muted small">A website sends inquiries to Aetherion with an intake key. Each key belongs to one business; inquiries become CRM leads in that business. Keys are stored only as a hash and shown once.</p>
    <ErrorNote error={err ?? keys.error} />
    {created && <div className="note" role="status"><b>New key for {created.label} — copy it now; it will not be shown again.</b><code className="selectable">{created.key}</code>
      <small className="muted">Set it on the website server as AETHERION_INTAKE_KEY, with AETHERION_URL pointing at this Aetherion server.</small><div><button className="btn sm" onClick={() => setCreated(null)}>I have stored it</button></div></div>}
    <div className="row wrap">
      <select aria-label="Business" value={f.business_id} onChange={(e) => setF({ ...f, business_id: e.target.value })}>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
      <input aria-label="Key label" placeholder="Label (e.g. studentloanssolutions.com)" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} />
      <select aria-label="File type for new leads" value={f.file_type} onChange={(e) => setF({ ...f, file_type: e.target.value })}>{INTAKE_FILE_TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
      <button className="btn btn-gold" disabled={!f.business_id || f.label.trim().length < 2} onClick={() => run(async () => { setCreated(await api('/tenant/intake-keys', { body: { ...f, label: f.label.trim() } })); setF({ ...f, label: '' }); })}>Create intake key</button>
    </div>
    {keys.data?.length ? <table className="table"><thead><tr><th>Label</th><th>Business</th><th>New leads as</th><th>Key</th><th>Last used</th><th>Status</th><th /></tr></thead>
      <tbody>{keys.data.map((k: any) => <tr key={k.id}><td>{k.label}</td><td>{k.business_name}</td><td>{k.file_type.replace(/_/g, ' ')}</td><td><code>{k.key_prefix}…</code></td><td>{k.last_used_at ? when(k.last_used_at) : 'never'}</td>
        <td>{k.revoked_at ? <Badge tone="muted">revoked</Badge> : <Badge tone="ok">active</Badge>}</td>
        <td>{!k.revoked_at && <button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Revoke the key “${k.label}”? The website using it will stop sending inquiries immediately.`)) run(() => api(`/tenant/intake-keys/${k.id}/revoke`, { body: {} })); }}>Revoke</button>}</td></tr>)}</tbody></table>
      : <p className="muted small">No intake keys yet.</p>}
  </Panel>;
}
