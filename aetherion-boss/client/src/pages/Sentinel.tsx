import { useState } from 'react';
import { api, when } from '../api';
import { useApp } from '../state';
import { Badge, ErrorNote, PageHeader, Panel, statusTone, useLoad } from '../components/ui';
import { PostureRing } from '../components/charts';
import { useNavigate } from 'react-router-dom';

export default function Sentinel() {
  const { me, can, tenantId } = useApp();
  const audit = useLoad(() => api('/sentinel/audit'), [tenantId]);
  const events = useLoad(() => api('/sentinel/security-events'), [tenantId]);
  const keys = useLoad(() => api('/sentinel/keys'));
  const sessions = useLoad(() => api('/auth/sessions'));
  const [verify, setVerify] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  const platformScope = me?.platform && !tenantId;
  const doVerify = async () => { setErr(null); try { setVerify(await api('/sentinel/audit/verify')); } catch (e) { setErr(e); } };
  const rotate = async (p: string) => { if (!confirm(`Rotate the ${p} key? New data will use the new key; existing data stays readable.`)) return; try { await api(`/sentinel/keys/${p}/rotate`, { body: {} }); keys.reload(); } catch (e) { setErr(e); } };
  return (
    <div>
      <PageHeader glyph="shield" title="Aetherion Sentinel" subtitle="Encryption, identity, tamper-evident audit and security monitoring" />
      <ErrorNote error={err} />
      <ProtectionStatus />
      <div className="grid-2">
        <Panel title="Cryptography">
          {keys.data && <><p>{keys.data.algorithm} · {keys.data.password_hashing} · PINs: {keys.data.pin_protection}</p>
            <table className="table compact"><thead><tr><th>Key</th><th>Current version</th><th>Versions held</th><th /></tr></thead><tbody>{keys.data.keys.map((k: any) => <tr key={k.purpose}><td>{k.purpose}</td><td>v{k.current_version}</td><td>{k.versions}</td>
              <td>{me?.platform && can('sentinel.admin') && <button className="btn sm" onClick={() => rotate(k.purpose)}>Rotate</button>}</td></tr>)}</tbody></table>
            <p className="muted small">Keys are stored outside the database and the document store.</p></>}
        </Panel>
        <Panel title="Audit chain integrity" actions={platformScope && can('sentinel.admin') && <button className="btn btn-gold sm" onClick={doVerify}>Verify chain</button>}>
          {!platformScope && <p className="muted small">The chain spans all tenants; the platform owner verifies it from platform scope.</p>}
          {verify && <p><Badge tone={verify.ok ? 'ok' : 'bad'}>{verify.ok ? 'intact' : 'TAMPERING DETECTED'}</Badge> {verify.checked} entries checked{verify.first_broken ? ` · first broken at #${verify.first_broken}` : ''}</p>}
          <h4>Your sessions</h4>
          <table className="table compact"><tbody>{sessions.data?.map((s: any) => <tr key={s.id}><td>{s.current ? <Badge tone="ok">this session</Badge> : s.revoked_at ? <Badge>revoked</Badge> : <Badge tone="cyan">active</Badge>}</td><td>{s.ip}</td><td>{when(s.last_seen_at)}</td>
            <td>{!s.current && !s.revoked_at && <button className="btn sm btn-ghost" onClick={() => api(`/auth/sessions/${s.id}/revoke`, { body: {} }).then(sessions.reload)}>Revoke</button>}</td></tr>)}</tbody></table>
        </Panel>
      </div>
      {platformScope && can('backup.manage') && <Backups />}
      <Panel title="Security events">
        <table className="table compact"><thead><tr><th>When</th><th>Kind</th><th>Severity</th><th>Detail</th></tr></thead>
          <tbody>{events.data?.map((e: any) => <tr key={e.id}><td>{when(e.created_at)}</td><td>{e.kind}</td><td><Badge tone={statusTone(e.severity)}>{e.severity}</Badge></td><td><small>{JSON.stringify(e.detail)}</small></td></tr>)}</tbody></table>
      </Panel>
      <Panel title="Audit log (hash-chained, append-only)">
        <table className="table compact"><thead><tr><th>#</th><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Hash</th></tr></thead>
          <tbody>{audit.data?.map((a: any) => <tr key={a.seq}><td>{a.seq}</td><td>{when(a.created_at)}</td><td>{a.actor_type}</td><td>{a.action}</td><td><small>{a.target_type} {a.target_id}</small></td><td><code>{a.hash_prefix}…</code></td></tr>)}</tbody></table>
      </Panel>
    </div>
  );
}

function Backups() {
  const b = useLoad(() => api('/ops/backups'));
  const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<unknown>(null);
  const act = async (label: string, fn: () => Promise<unknown>) => { setBusy(label); setErr(null); try { await fn(); b.reload(); } catch (e) { setErr(e); } finally { setBusy(null); } };
  return <Panel title="Encrypted backups & verified restore" actions={<button className="btn btn-gold sm" disabled={!!busy} onClick={() => act('backup', () => api('/ops/backups', { body: {} }))}>{busy === 'backup' ? 'Backing up…' : 'Back up now'}</button>}>
    <ErrorNote error={err} />
    {b.data && <p className="muted small">Schedule: every {b.data.schedule.interval_hours || '—'} h (0 = off) · keep {b.data.schedule.retention} · verify after backup: {String(b.data.schedule.verify_after_backup)} · directory {b.data.schedule.directory}. Keys are never stored in backups — back up the key directory separately.</p>}
    <table className="table compact"><thead><tr><th>Started</th><th>Trigger</th><th>Status</th><th>Size</th><th>Restore verification</th><th /></tr></thead>
      <tbody>{b.data?.backups.map((x: any) => <tr key={x.id}><td>{when(x.started_at)}</td><td>{x.trigger}</td><td><Badge tone={x.status === 'succeeded' ? 'ok' : x.status === 'running' ? 'warn' : 'bad'}>{x.status}</Badge>{x.error && <small className="err"> {x.error}</small>}</td>
        <td>{x.bytes ? `${(x.bytes / 1048576).toFixed(2)} MB` : '—'}</td>
        <td>{x.verify_status ? <><Badge tone={x.verify_status === 'passed' ? 'ok' : 'bad'}>{x.verify_status}</Badge> <small className="muted">{x.verify_detail?.rows} rows · {x.verify_detail?.tables} tables · {when(x.verified_at)}</small></> : '—'}</td>
        <td>{x.status === 'succeeded' && <button className="btn sm" disabled={!!busy} onClick={() => act(x.id, () => api(`/ops/backups/${x.id}/verify`, { body: {} }))}>{busy === x.id ? 'Restoring to scratch DB…' : 'Verify restore'}</button>}</td></tr>)}</tbody></table>
  </Panel>;
}

const FIX: Record<string, { text: string; to?: string }> = {
  tenant_isolation: { text: 'Every business table must enforce row-level security — run the migrations.' },
  audit_chain: { text: 'Verify the chain from platform scope; investigate any broken link immediately.' },
  backups: { text: 'Run “Back up now” and “Verify restore”, or set BACKUP_INTERVAL_HOURS for scheduled backups.' },
  mfa: { text: 'Require MFA for every staff account (Tenants → Users, or My account & security).', to: '/account' },
  threats: { text: 'Review the critical events below and the affected accounts.' },
  encryption: { text: 'Restore the key directory from its offline backup.' },
};
/** Protection-status hero: real controls, scanned on demand (inspired by antivirus “protection status” consoles). */
function ProtectionStatus() {
  const nav = useNavigate(); const [n, setN] = useState(0); const [scanning, setScanning] = useState(false);
  const ex = useLoad(() => api('/mission/executive?days=7'), [n]);
  const scan = async () => { setScanning(true); try { await api('/mission/executive?days=7'); } finally { setN((x) => x + 1); setScanning(false); } };   // real re-evaluation, no artificial delay
  const p = ex.data?.posture;
  return <section className={`protection ${scanning ? 'scanning' : ''}`} aria-label="Protection status">
    <div className="prot-ring">{p ? <PostureRing score={p.score} passed={p.passed} total={p.total} size={190} /> : <div className="skeleton round" />}</div>
    <div className="prot-body">
      <div className="prot-head"><h2>{!p ? 'Checking…' : p.score === 100 ? 'Fully protected' : p.score >= 60 ? 'Protected — attention needed' : 'At risk'}</h2>
        <button className="btn btn-gold" disabled={scanning} onClick={scan}>{scanning ? 'Scanning…' : 'Run security check'}</button></div>
      <p className="muted small">Each control is evaluated live against the database, the key store and the backup history{ex.data ? ` · checked ${new Date(ex.data.generated_at).toLocaleTimeString()}` : ''}.</p>
      <ul className="prot-list">{p?.controls.map((c: any) => <li key={c.key} className={c.ok === null ? 'na' : c.ok ? 'ok' : 'bad'}>
        <span className="pi" aria-hidden>{c.ok === null ? '–' : c.ok ? '✓' : '!'}</span><div><b>{c.label}</b><small>{c.detail}</small>
          {c.ok === false && FIX[c.key] && <small className="fix">{FIX[c.key].text} {FIX[c.key].to && <button className="link" onClick={() => nav(FIX[c.key].to!)}>Open</button>}</small>}</div>
        <Badge tone={c.ok === null ? 'muted' : c.ok ? 'ok' : 'bad'}>{c.ok === null ? 'platform only' : c.ok ? 'passing' : 'action needed'}</Badge></li>)}</ul>
    </div>
  </section>;
}
