import { useMemo, useState } from 'react';
import { api, when } from '../api';
import { useApp } from '../state';
import { Badge, Chart3DView, Empty, ErrorNote, PageHeader, Panel, Stat, useLoad } from '../components/ui';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const tone = (a: string): any => ({ on_time: 'ok', late: 'warn', absent: 'bad', not_clocked_in: 'warn', upcoming: 'cyan' }[a] ?? 'muted');
const startOfWeek = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - x.getDay()); return x; };

export default function Workforce() {
  const { can } = useApp();
  const [week, setWeek] = useState(() => startOfWeek(new Date()));
  const end = useMemo(() => new Date(week.getTime() + 7 * 864e5), [week]);
  const employees = useLoad(() => api('/workforce/employees'));
  const users = useLoad(() => (can('users.manage') ? api('/tenant/users') : Promise.resolve([])));
  const shifts = useLoad(() => api(`/workforce/shifts?from=${week.toISOString()}&to=${end.toISOString()}`), [week]);
  const att = useLoad(() => api(`/workforce/attendance?from=${week.toISOString()}&to=${end.toISOString()}`), [week]);
  const qa = useLoad(() => api('/workforce/qa'));
  const [err, setErr] = useState<unknown>(null);
  const [ne, setNe] = useState({ full_name: '', title: '', employment_type: 'agent', user_id: '' });
  const [ns, setNs] = useState({ employee_id: '', day: '', start: '09:00', end: '17:00', position: '' });
  const [q, setQ] = useState({ employee_id: '', criteria: [{ name: 'Greeting & verification', weight: 1, score: 100 }, { name: 'Accuracy', weight: 2, score: 90 }, { name: 'Resolution', weight: 2, score: 90 }, { name: 'Compliance', weight: 3, score: 100 }], comments: '', coaching_notes: '' });
  const run = async (fn: () => Promise<unknown>, after: () => void) => { setErr(null); try { await fn(); after(); } catch (e) { setErr(e); } };
  const addShift = (override = false): Promise<void> => run(async (): Promise<void> => {
    const s = new Date(`${ns.day}T${ns.start}`), e = new Date(`${ns.day}T${ns.end}`);
    try { await api('/workforce/shifts', { body: { employee_id: ns.employee_id, starts_at: s.toISOString(), ends_at: e.toISOString(), position: ns.position || undefined, allow_outside_availability: override } }); }
    catch (x: any) { if (x.code === "outside_availability" && confirm(`${x.message}\n\nSchedule anyway?`)) { await addShift(true); return; } throw x; }
  }, () => { shifts.reload(); att.reload(); });
  const days = Array.from({ length: 7 }, (_, i) => new Date(week.getTime() + i * 864e5));
  const totals = (att.data ?? []).reduce((a: any, r: any) => ({ on_time: a.on_time + r.on_time, late: a.late + r.late, absent: a.absent + r.absent, hours: a.hours + r.worked_hours }), { on_time: 0, late: 0, absent: 0, hours: 0 });
  return (
    <div>
      <PageHeader glyph="workforce" title="Workforce Assurance" subtitle="Employees, schedules, attendance from real clock-ins, and transparent QA" />
      <ErrorNote error={err} />
      <div className="stat-grid wide">
        <Stat label="Employees" value={employees.data?.filter((e: any) => e.status === 'active').length ?? '…'} />
        <Stat label="Shifts this week" value={shifts.data?.length ?? '…'} />
        <Stat label="On time / late / absent" value={`${totals.on_time} / ${totals.late} / ${totals.absent}`} tone={totals.absent ? 'warn' : undefined} />
        <Stat label="Hours worked (week)" value={totals.hours.toFixed(1)} />
      </div>
      {(shifts.data?.length ?? 0) > 0 && <Panel title="Attendance this week (3D, live data)">
        <Chart3DView title="Attendance by outcome" data={[{ label: 'On time', value: totals.on_time, color: 'ok' }, { label: 'Late', value: totals.late, color: 'warn' }, { label: 'Absent', value: totals.absent, color: 'bad' },
          { label: 'Scheduled shifts', value: shifts.data?.length ?? 0, color: 'cyan' }]} />
      </Panel>}
      <Panel title="Schedule" actions={<div className="row"><button className="btn sm" onClick={() => setWeek(new Date(week.getTime() - 7 * 864e5))}>←</button><b>{week.toLocaleDateString()} – {new Date(end.getTime() - 1).toLocaleDateString()}</b><button className="btn sm" onClick={() => setWeek(new Date(week.getTime() + 7 * 864e5))}>→</button></div>}>
        <div className="week-grid">
          <div className="wg-head" />{days.map((d) => <div key={d.toISOString()} className="wg-head">{DAYS[d.getDay()]} {d.getDate()}</div>)}
          {(employees.data ?? []).filter((e: any) => e.status === 'active').map((e: any) => <div key={e.id} className="wg-row">
            <div className="wg-name">{e.full_name}<small>{e.title}</small></div>
            {days.map((d) => <div key={d.toISOString()} className="wg-cell">{(shifts.data ?? []).filter((s: any) => s.employee_id === e.id && new Date(s.starts_at).toDateString() === d.toDateString()).map((s: any) => (
              <div key={s.id} className={`shift shift-${s.attendance}`} title={s.position ?? ''}>
                {new Date(s.starts_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}–{new Date(s.ends_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                <Badge tone={tone(s.attendance)}>{s.attendance.replace(/_/g, ' ')}</Badge>
                {can('workforce.manage') && <button className="link" onClick={() => run(() => api(`/workforce/shifts/${s.id}/cancel`, { body: {} }), shifts.reload)}>cancel</button>}
              </div>))}</div>)}
          </div>)}
        </div>
        {can('workforce.manage') && <div className="row wrap">
          <select aria-label="Employee" value={ns.employee_id} onChange={(e) => setNs({ ...ns, employee_id: e.target.value })}><option value="">Employee…</option>{employees.data?.filter((e: any) => e.status === 'active').map((e: any) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select>
          <input type="date" value={ns.day} onChange={(e) => setNs({ ...ns, day: e.target.value })} aria-label="Day" />
          <input type="time" value={ns.start} onChange={(e) => setNs({ ...ns, start: e.target.value })} aria-label="Start" /><input type="time" value={ns.end} onChange={(e) => setNs({ ...ns, end: e.target.value })} aria-label="End" />
          <input placeholder="Position / queue" value={ns.position} onChange={(e) => setNs({ ...ns, position: e.target.value })} />
          <button className="btn btn-gold" disabled={!ns.employee_id || !ns.day} onClick={() => addShift()}>Schedule shift</button></div>}
      </Panel>
      <div className="grid-2">
        <Panel title="Attendance (this week)">
          {att.data?.length === 0 ? <Empty>No shifts this week.</Empty> : <table className="table compact"><thead><tr><th>Employee</th><th>Shifts</th><th>On time</th><th>Late</th><th>Absent</th><th>Scheduled h</th><th>Worked h</th></tr></thead>
            <tbody>{att.data?.map((r: any) => <tr key={r.employee_id}><td>{r.employee_name}</td><td>{r.shifts}</td><td>{r.on_time}</td><td>{r.late}</td><td>{r.absent}</td><td>{r.scheduled_hours}</td><td>{r.worked_hours}</td></tr>)}</tbody></table>}
          <p className="muted small">Late = clock-in more than 5 minutes after shift start. Computed from time entries; supervisor corrections are audited.</p>
        </Panel>
        <Panel title="Employees">
          <table className="table compact"><tbody>{employees.data?.map((e: any) => <tr key={e.id}><td><b>{e.full_name}</b><br /><small className="muted">{e.title} · {e.employment_type}</small></td><td>{e.login_email ? <Badge tone="cyan">portal</Badge> : <Badge>no login</Badge>}</td><td><Badge tone={e.status === 'active' ? 'ok' : 'muted'}>{e.status}</Badge></td></tr>)}</tbody></table>
          {can('workforce.manage') && <div className="row wrap">
            <input placeholder="Full name" value={ne.full_name} onChange={(e) => setNe({ ...ne, full_name: e.target.value })} /><input placeholder="Title" value={ne.title} onChange={(e) => setNe({ ...ne, title: e.target.value })} />
            <select aria-label="Employment type" value={ne.employment_type} onChange={(e) => setNe({ ...ne, employment_type: e.target.value })}>{['agent', 'full_time', 'part_time', 'contractor'].map((t) => <option key={t}>{t}</option>)}</select>
            <select aria-label="Linked login" value={ne.user_id} onChange={(e) => setNe({ ...ne, user_id: e.target.value })}><option value="">Link login (optional)…</option>{(users.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select>
            <button className="btn btn-gold" disabled={!ne.full_name} onClick={() => run(() => api('/workforce/employees', { body: { ...ne, user_id: ne.user_id || undefined, title: ne.title || undefined } }), () => { setNe({ ...ne, full_name: '', title: '' }); employees.reload(); })}>Add employee</button></div>}
        </Panel>
      </div>
      <Panel title="Quality assurance">
        {can('workforce.manage') && <div className="stack">
          <div className="row wrap"><select aria-label="Employee" value={q.employee_id} onChange={(e) => setQ({ ...q, employee_id: e.target.value })}><option value="">Employee…</option>{employees.data?.map((e: any) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select>
            {q.criteria.map((c, i) => <label key={c.name} className="field compact-inline"><span>{c.name} (×{c.weight})</span><input type="number" min={0} max={100} value={c.score} onChange={(e) => { const x = [...q.criteria]; x[i] = { ...c, score: Number(e.target.value) }; setQ({ ...q, criteria: x }); }} /></label>)}</div>
          <div className="row wrap"><input placeholder="Comments" value={q.comments} onChange={(e) => setQ({ ...q, comments: e.target.value })} /><input placeholder="Coaching notes" value={q.coaching_notes} onChange={(e) => setQ({ ...q, coaching_notes: e.target.value })} />
            <button className="btn btn-gold" disabled={!q.employee_id} onClick={() => run(() => api('/workforce/qa', { body: q }), qa.reload)}>Record scorecard</button></div>
        </div>}
        <table className="table compact"><thead><tr><th>When</th><th>Employee</th><th>Client</th><th>Score</th><th>Criteria</th><th>Acknowledged</th></tr></thead>
          <tbody>{qa.data?.map((r: any) => <tr key={r.id}><td>{when(r.created_at)}</td><td>{r.employee_name}</td><td>{r.client_name}</td><td><Badge tone={r.score >= 85 ? 'ok' : r.score >= 70 ? 'warn' : 'bad'}>{r.score}</Badge></td><td><small>{r.criteria.map((c: any) => `${c.name} ${c.score}×${c.weight}`).join(' · ')}</small></td><td>{when(r.acknowledged_at)}</td></tr>)}</tbody></table>
        <p className="muted small">Score = Σ(score × weight) ÷ Σ(weight). Agents see and acknowledge their scorecards in the employee portal.</p>
      </Panel>
    </div>
  );
}
