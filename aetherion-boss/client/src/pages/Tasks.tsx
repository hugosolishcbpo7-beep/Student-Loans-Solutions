import { useState } from 'react';
import { api, when } from '../api';
import { useApp } from '../state';
import { ErrorNote, PageHeader, Panel, useLoad } from '../components/ui';

const COLS = [['open', 'Open'], ['in_progress', 'In progress'], ['done', 'Done'], ['cancelled', 'Cancelled']] as const;

export default function Tasks() {
  const { can } = useApp();
  const tasks = useLoad(() => api('/tasks'));
  const users = useLoad(() => (can('users.manage') ? api('/tenant/users') : Promise.resolve([])));
  const [title, setTitle] = useState(''); const [assignee, setAssignee] = useState(''); const [due, setDue] = useState(''); const [err, setErr] = useState<unknown>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const create = async () => { try { await api('/tasks', { body: { title, assignee_user_id: assignee || undefined, due_at: due ? new Date(due).toISOString() : undefined } }); setTitle(''); tasks.reload(); } catch (e) { setErr(e); } };
  const move = async (id: string, status: string) => { await api(`/tasks/${id}`, { method: 'PATCH', body: { status } }).catch(setErr); tasks.reload(); };
  const load = (tasks.data ?? []).filter((t: any) => t.status === 'open' || t.status === 'in_progress').reduce((m: Record<string, number>, t: any) => ({ ...m, [t.assignee ?? 'Unassigned']: (m[t.assignee ?? 'Unassigned'] ?? 0) + 1 }), {});
  return (
    <div>
      <PageHeader glyph="workforce" title="Workforce Assurance & Tasks" subtitle="Assignments, workload and completion — drag cards between columns" />
      {can('tasks.write') && <Panel><div className="row wrap">
        <input placeholder="Task title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <select aria-label="Assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)}><option value="">Unassigned</option>{(users.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select>
        <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due" />
        <button className="btn btn-gold" disabled={!title} onClick={create}>Add task</button></div><ErrorNote error={err} /></Panel>}
      <div className="workload">{Object.entries(load).map(([who, n]) => <span key={who} className="chip">{who}: <b>{n as number}</b> open</span>)}</div>
      <div className="kanban">
        {COLS.map(([k, label]) => (
          <div key={k} className="kanban-col" onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag) move(drag, k); setDrag(null); }}>
            <h4>{label} <span className="muted">{(tasks.data ?? []).filter((t: any) => t.status === k).length}</span></h4>
            {(tasks.data ?? []).filter((t: any) => t.status === k).map((t: any) => (
              <div key={t.id} className="kanban-card" draggable={can('tasks.write')} onDragStart={() => setDrag(t.id)}>
                <b>{t.title}</b>
                <small>{t.assignee ?? 'Unassigned'}{t.due_at && ` · due ${when(t.due_at)}`}</small>
                <small className="muted">by {t.created_by_type}{t.related_type ? ` · ${t.related_type}` : ''}</small>
              </div>))}
          </div>))}
      </div>
    </div>
  );
}
