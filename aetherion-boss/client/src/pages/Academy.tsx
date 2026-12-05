import { useEffect, useState } from 'react';
import { api, when } from '../api';
import { useApp } from '../state';
import { Badge, Chart3DView, Empty, ErrorNote, Field, PageHeader, Panel, useLoad } from '../components/ui';

export default function Academy() {
  const { can } = useApp();
  return can('academy.manage') ? <Instructor /> : <MyLearning />;
}

function Instructor() {
  const courses = useLoad(() => api('/academy/courses'));
  const [open, setOpen] = useState<string | null>(null); const [tab, setTab] = useState<'teach' | 'learn'>('teach');
  const [nc, setNc] = useState({ title: '', description: '' }); const [err, setErr] = useState<unknown>(null);
  return (
    <div>
      <PageHeader glyph="academy" title="MCA Financing Academy" subtitle="Courses, lessons, server-graded assessments and verifiable certificates"
        actions={<div className="row"><button aria-pressed={tab === 'teach'} className={`btn ${tab === 'teach' ? 'btn-gold' : ''}`} onClick={() => setTab('teach')}>Instructor</button><button aria-pressed={tab === 'learn'} className={`btn ${tab === 'learn' ? 'btn-gold' : ''}`} onClick={() => setTab('learn')}>My learning</button></div>} />
      {tab === 'learn' ? <MyLearning embedded /> : <>
        <ErrorNote error={err} />
        <Panel title="Courses">
          {(courses.data?.length ?? 0) > 0 && <Chart3DView title="Enrollment and completion" height={150} data={(courses.data ?? []).slice(0, 4).flatMap((c: any) => [{ label: `${c.title.slice(0, 22)} · enrolled`, value: Number(c.enrolled), color: 'cyan' }, { label: `${c.title.slice(0, 22)} · completed`, value: Number(c.completed), color: 'gold' }])} />}
          <table className="table"><thead><tr><th>Course</th><th>Status</th><th>Lessons</th><th>Assessments</th><th>Enrolled</th><th>Completed</th></tr></thead>
            <tbody>{courses.data?.map((c: any) => <tr key={c.id} className="clickable" onClick={() => setOpen(c.id)}><td><b>{c.title}</b><br /><small className="muted">{c.business_name}</small></td><td><Badge tone={c.status === 'published' ? 'ok' : 'warn'}>{c.status}</Badge></td><td>{c.lessons}</td><td>{c.assessments}</td><td>{c.enrolled}</td><td>{c.completed}</td></tr>)}</tbody></table>
          <div className="row wrap"><input placeholder="New course title" value={nc.title} onChange={(e) => setNc({ ...nc, title: e.target.value })} /><input placeholder="Description" value={nc.description} onChange={(e) => setNc({ ...nc, description: e.target.value })} />
            <button className="btn btn-gold" disabled={nc.title.length < 3} onClick={async () => { try { const c = await api('/academy/courses', { body: { title: nc.title, description: nc.description || undefined } }); setNc({ title: '', description: '' }); courses.reload(); setOpen(c.id); } catch (e) { setErr(e); } }}>Create course</button></div>
        </Panel>
        {open && <CourseEditor id={open} onChange={courses.reload} onClose={() => setOpen(null)} />}
      </>}
    </div>
  );
}

function CourseEditor({ id, onChange, onClose }: { id: string; onChange: () => void; onClose: () => void }) {
  const d = useLoad(() => api(`/academy/courses/${id}`), [id]);
  const users = useLoad(() => api('/tenant/users').catch(() => []));
  const [err, setErr] = useState<unknown>(null);
  const [nl, setNl] = useState({ title: '', body: '', min_seconds: 60 });
  const [na, setNa] = useState<any>({ title: '', kind: 'quiz', passing_score: 80, max_attempts: 3, time_limit_minutes: '', questions: [{ id: 'q1', prompt: '', options: ['', ''], answer: 0 }] });
  const [enroll, setEnroll] = useState<string[]>([]);
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); d.reload(); onChange(); } catch (e) { setErr(e); } };
  if (!d.data) return null;
  const c = d.data.course;
  const setQ = (i: number, p: any) => { const qs = [...na.questions]; qs[i] = { ...qs[i], ...p }; setNa({ ...na, questions: qs }); };
  return (
    <Panel title={<>{c.title} <Badge tone={c.status === 'published' ? 'ok' : 'warn'}>{c.status}</Badge></>} actions={<div className="row">{c.status !== 'published' && <button className="btn btn-gold sm" onClick={() => run(() => api(`/academy/courses/${id}/publish`, { body: {} }))}>Publish</button>}<button className="btn btn-ghost sm" onClick={onClose}>Close</button></div>}>
      <ErrorNote error={err} />
      <div className="grid-2">
        <div>
          <h4>Lessons</h4>
          <ol>{d.data.lessons.map((l: any) => <li key={l.id}><b>{l.title}</b> <small className="muted">min {l.min_seconds}s</small></li>)}</ol>
          <div className="stack"><input placeholder="Lesson title" value={nl.title} onChange={(e) => setNl({ ...nl, title: e.target.value })} /><textarea rows={5} placeholder="Lesson content" value={nl.body} onChange={(e) => setNl({ ...nl, body: e.target.value })} />
            <div className="row"><Field label="Minimum study seconds"><input type="number" min={0} value={nl.min_seconds} onChange={(e) => setNl({ ...nl, min_seconds: Number(e.target.value) })} /></Field>
              <button className="btn" disabled={!nl.title || !nl.body} onClick={() => run(async () => { await api(`/academy/courses/${id}/lessons`, { body: nl }); setNl({ title: '', body: '', min_seconds: 60 }); })}>Add lesson</button></div></div>
          <h4>Assessments</h4>
          <ul>{d.data.assessments.map((a: any) => <li key={a.id}><Badge tone={a.kind === 'exam' ? 'gold' : 'cyan'}>{a.kind}</Badge> {a.title} · {a.questions.length} questions · pass {a.passing_score}% · {a.max_attempts} attempts{a.time_limit_minutes ? ` · ${a.time_limit_minutes} min` : ''}</li>)}</ul>
        </div>
        <div>
          <h4>New assessment</h4>
          <div className="row wrap"><input placeholder="Title" value={na.title} onChange={(e) => setNa({ ...na, title: e.target.value })} /><select aria-label="Assessment type" value={na.kind} onChange={(e) => setNa({ ...na, kind: e.target.value })}><option value="quiz">Quiz</option><option value="exam">Final exam</option></select>
            <label>Pass % <input type="number" style={{ width: 60 }} value={na.passing_score} onChange={(e) => setNa({ ...na, passing_score: Number(e.target.value) })} /></label>
            <label>Attempts <input type="number" style={{ width: 50 }} value={na.max_attempts} onChange={(e) => setNa({ ...na, max_attempts: Number(e.target.value) })} /></label>
            <label>Minutes <input style={{ width: 50 }} value={na.time_limit_minutes} onChange={(e) => setNa({ ...na, time_limit_minutes: e.target.value })} /></label></div>
          {na.questions.map((q: any, i: number) => <div key={i} className="question-edit">
            <input placeholder={`Question ${i + 1}`} value={q.prompt} onChange={(e) => setQ(i, { prompt: e.target.value })} />
            {q.options.map((o: string, j: number) => <label key={j} className="row"><input type="radio" name={`ans-${i}`} checked={q.answer === j} onChange={() => setQ(i, { answer: j })} title="Correct answer" />
              <input placeholder={`Option ${j + 1}`} value={o} onChange={(e) => { const os = [...q.options]; os[j] = e.target.value; setQ(i, { options: os }); }} /></label>)}
            <button className="btn btn-ghost sm" onClick={() => setQ(i, { options: [...q.options, ''] })}>+ option</button>
          </div>)}
          <div className="row"><button className="btn sm" onClick={() => setNa({ ...na, questions: [...na.questions, { id: `q${na.questions.length + 1}`, prompt: '', options: ['', ''], answer: 0 }] })}>+ question</button>
            <button className="btn btn-gold" disabled={!na.title} onClick={() => run(async () => { await api(`/academy/courses/${id}/assessments`, { body: { ...na, time_limit_minutes: na.time_limit_minutes ? Number(na.time_limit_minutes) : undefined } }); setNa({ ...na, title: '', questions: [{ id: 'q1', prompt: '', options: ['', ''], answer: 0 }] }); })}>Save assessment</button></div>
          <p className="muted small">The selected radio marks the correct answer. Answer keys stay on the server and are never sent to learners.</p>
        </div>
      </div>
      <h4>Roster</h4>
      <table className="table compact"><thead><tr><th>Learner</th><th>Status</th><th>Lessons</th><th>Best exam</th><th>Certificate</th></tr></thead>
        <tbody>{d.data.roster.map((r: any) => <tr key={r.id}><td>{r.display_name}<br /><small className="muted">{r.email}</small></td><td><Badge tone={r.status === 'completed' ? 'ok' : 'cyan'}>{r.status}</Badge></td><td>{r.lessons_done}/{d.data.lessons.length}</td><td>{r.best_exam ?? '—'}</td><td>{r.certificate ? <a href={`/verify/${r.certificate}`} target="_blank" rel="noreferrer">{r.certificate}</a> : '—'}</td></tr>)}</tbody></table>
      {c.status === 'published' && <div className="row wrap"><select aria-label="Learners to enroll" multiple value={enroll} onChange={(e) => setEnroll([...e.target.selectedOptions].map((o) => o.value))} style={{ minWidth: 260, minHeight: 80 }}>{(users.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.display_name} ({u.roles.join(', ')})</option>)}</select>
        <button className="btn btn-gold" disabled={!enroll.length} onClick={() => run(async () => { await api(`/academy/courses/${id}/enroll`, { body: { user_ids: enroll } }); setEnroll([]); })}>Enroll selected</button></div>}
    </Panel>
  );
}

export function MyLearning({ embedded }: { embedded?: boolean }) {
  const my = useLoad(() => api('/academy/my'));
  const [course, setCourse] = useState<string | null>(null);
  return (
    <div>
      {!embedded && <PageHeader glyph="academy" title="My learning" subtitle="MCA Financing Academy" />}
      {!course ? <Panel title="My courses">{my.data?.length === 0 ? <Empty>You are not enrolled in any course yet.</Empty> :
        <div className="course-cards">{my.data?.map((c: any) => <button key={c.course_id} className="course-card" onClick={() => setCourse(c.course_id)}>
          <b>{c.title}</b><small>{c.lessons_done}/{c.lessons} lessons</small><div className="progress"><div style={{ width: `${(c.lessons_done / Math.max(1, c.lessons)) * 100}%` }} /></div>
          {c.certificate_serial ? <Badge tone="ok">Certified · {c.certificate_serial}</Badge> : <Badge tone="cyan">{c.status}</Badge>}</button>)}</div>}</Panel>
        : <CoursePlayer id={course} onBack={() => { setCourse(null); my.reload(); }} />}
    </div>
  );
}

function CoursePlayer({ id, onBack }: { id: string; onBack: () => void }) {
  const d = useLoad(() => api(`/academy/my/courses/${id}`), [id]);
  const [lesson, setLesson] = useState<any>(null); const [attempt, setAttempt] = useState<any>(null); const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<any>(null); const [err, setErr] = useState<unknown>(null); const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const openLesson = async (l: any) => { setErr(null); setResult(null); setAttempt(null); try { setLesson({ ...(await api(`/academy/my/lessons/${l.id}`)), openedAt: Date.now() }); d.reload(); } catch (e) { setErr(e); } };
  const complete = async () => { setErr(null); try { await api(`/academy/my/lessons/${lesson.id}/complete`, { body: {} }); setLesson(null); d.reload(); } catch (e) { setErr(e); } };
  const start = async (a: any) => { setErr(null); setResult(null); setLesson(null); try { setAttempt({ ...(await api(`/academy/my/assessments/${a.id}/attempts`, { body: {} })), title: a.title, startedLocal: Date.now() }); setAnswers({}); } catch (e) { setErr(e); } };
  const submit = async () => { setErr(null); try { setResult(await api(`/academy/my/attempts/${attempt.attempt_id}/submit`, { body: { answers } })); setAttempt(null); d.reload(); } catch (e) { setErr(e); } };
  if (!d.data) return <p className="muted">Loading…</p>;
  const waitLeft = lesson ? Math.max(0, lesson.min_seconds - Math.floor((now - lesson.openedAt) / 1000)) : 0;
  return (
    <Panel title={d.data.course.title} actions={<button className="btn btn-ghost sm" onClick={onBack}>← My courses</button>}>
      <ErrorNote error={err} />
      {d.data.certificate && <div className="certificate"><div className="cert-title">{d.data.course.certificate_title}</div><div>Certificate {d.data.certificate.serial} · score {d.data.certificate.score} · issued {when(d.data.certificate.issued_at)}</div><a href={`/verify/${d.data.certificate.serial}`} target="_blank" rel="noreferrer">Public verification link</a></div>}
      <div className="grid-2">
        <div>
          <h4>Lessons</h4>
          <ol className="lesson-list">{d.data.lessons.map((l: any) => <li key={l.id}><button className="link" onClick={() => openLesson(l)}>{l.title}</button> {l.completed_at ? <Badge tone="ok">done</Badge> : l.opened_at ? <Badge tone="warn">in progress</Badge> : null}</li>)}</ol>
          <h4>Assessments</h4>
          {d.data.assessments.map((a: any) => <div key={a.id} className="row wrap assessment-row"><Badge tone={a.kind === 'exam' ? 'gold' : 'cyan'}>{a.kind}</Badge><b>{a.title}</b><small className="muted">{a.questions} questions · pass {a.passing_score}% · {a.attempts_used}/{a.max_attempts} attempts{a.best_score !== null ? ` · best ${a.best_score}%` : ''}</small>
            {a.passed ? <Badge tone="ok">passed</Badge> : a.attempts_used < a.max_attempts && <button className="btn sm btn-gold" onClick={() => start(a)}>Start</button>}</div>)}
        </div>
        <div>
          {lesson && <div className="lesson-view"><h3>{lesson.title}</h3><div className="lesson-body">{lesson.body}</div>
            <button className="btn btn-gold" disabled={waitLeft > 0} onClick={complete}>{waitLeft > 0 ? `Keep studying… ${waitLeft}s` : 'Mark lesson complete'}</button></div>}
          {attempt && <div className="exam"><h3>{attempt.title}</h3>{attempt.time_limit_minutes && <p className="muted">Time remaining: {Math.max(0, attempt.time_limit_minutes * 60 - Math.floor((now - attempt.startedLocal) / 1000))}s</p>}
            {attempt.questions.map((q: any, i: number) => <fieldset key={q.id}><legend>{i + 1}. {q.prompt}</legend>{q.options.map((o: string, j: number) => <label key={j} className="check block"><input type="radio" name={q.id} checked={answers[q.id] === j} onChange={() => setAnswers({ ...answers, [q.id]: j })} /> {o}</label>)}</fieldset>)}
            <button className="btn btn-gold" disabled={Object.keys(answers).length < attempt.questions.length} onClick={submit}>Submit answers</button></div>}
          {result && <div className={`check-result ${result.passed ? 'ok' : 'bad'}`}><b>{result.passed ? 'Passed' : 'Not passed'}</b> — {result.correct}/{result.total} correct ({result.score}%){result.expired && ' · time limit exceeded'}{result.certificate && <div>Certificate issued: {result.certificate.serial}</div>}</div>}
        </div>
      </div>
    </Panel>
  );
}
