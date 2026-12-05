import { useState } from 'react';
import { api, when, download as dl } from '../api';
import { useApp } from '../state';
import { Empty, ErrorNote, PageHeader, Panel, useLoad } from '../components/ui';

export default function Documents() {
  const { can } = useApp();
  const docs = useLoad(() => api('/documents'));
  const [cat, setCat] = useState('general'); const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  const upload = async (file: File) => {
    setBusy(true); setErr(null);
    try {
      const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = rej; r.readAsDataURL(file); });
      await api('/documents', { body: { name: file.name, mime: file.type || 'application/octet-stream', category: cat, content_base64: b64 } }); docs.reload();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const download = (d: any) => dl(`/documents/${d.id}/download`, d.name).catch(setErr);
  return (
    <div>
      <PageHeader glyph="shield" title="Documents" subtitle="AES-256-GCM encrypted at rest, versioned, integrity-checked (SHA-256) and audited" />
      {can('docs.write') && <Panel><div className="row wrap">
        <select aria-label="Document category" value={cat} onChange={(e) => setCat(e.target.value)}>{['general', 'agreement', 'identity', 'financial', 'application', 'correspondence'].map((c) => <option key={c}>{c}</option>)}</select>
        <input type="file" aria-label="Upload document" disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />{busy && <span className="muted">Encrypting & uploading…</span>}
      </div><ErrorNote error={err} /></Panel>}
      <Panel>{docs.data?.length === 0 ? <Empty>No documents.</Empty> : <table className="table"><thead><tr><th>Name</th><th>Category</th><th>Version</th><th>Size</th><th>SHA-256</th><th>Uploaded</th><th /></tr></thead>
        <tbody>{docs.data?.map((d: any) => <tr key={d.id}><td>{d.name}</td><td>{d.category}</td><td>v{d.version}</td><td>{(d.size_bytes / 1024).toFixed(1)} KB</td><td><code>{d.sha256.slice(0, 12)}…</code></td><td>{when(d.created_at)}</td>
          <td><button className="btn sm" onClick={() => download(d)}>Download</button></td></tr>)}</tbody></table>}</Panel>
    </div>
  );
}
