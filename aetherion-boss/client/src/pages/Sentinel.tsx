import { useState } from 'react';
import { api, when } from '../api';
import { useApp } from '../state';
import { Badge, ErrorNote, PageHeader, Panel, statusTone, useLoad } from '../components/ui';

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
