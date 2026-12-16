import { useState, useEffect, useCallback, useMemo } from 'react'
import { useNavigate, useSearchParams, Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import AppHeader from '../components/AppHeader'
import { relTime } from '../components/alerts/useNotifications'
import { WEEKDAYS, kindLabel, dayText, timeText, dayDiff, isActive, isOverdue, sortTasks, stillOn, TASK_KINDS } from '../utils/meetings'
import { MONO, SANS, card, input, btn, useTeam, makeNameOf } from '../components/meetings/kit'
import { Chip, Pill, Empty, ErrorNote } from '../components/meetings/ui'
import TaskRow from '../components/meetings/TaskRow'
import TaskModal from '../components/meetings/TaskModal'
import TaskDetail from '../components/meetings/TaskDetail'
import MeetingForm from '../components/meetings/MeetingForm'

// /meetings — the team's meetings and everything that comes out of them.
//   Upcoming  this week's meetings, the weekly series, on-the-fly ones
//   Tasks     tasks / issues / requests between Pulse users, with TATs
//   Past      every meeting held and every decision taken, searchable
//   Team      who is carrying what, and how they are closing

const TABS = [['upcoming', 'Upcoming'], ['tasks', 'Tasks'], ['past', 'Past & decisions'], ['team', 'Team']]

const CSS = `
.mt-wrap { max-width: 1180px; margin: 0 auto; padding: 18px 20px calc(110px + env(safe-area-inset-bottom, 0px)); }
.mt-tabs { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; }
.mt-tabs::-webkit-scrollbar { display: none; }
.mt-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.mt-cols { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 16px; align-items: start; }
.mt-teamrow { display: grid; grid-template-columns: minmax(120px, 1.5fr) repeat(7, minmax(0, 1fr)); gap: 8px; align-items: center; }
@media (max-width: 860px) { .mt-cols { grid-template-columns: 1fr; } }
@media (max-width: 640px) {
  .mt-wrap { padding: 14px 12px calc(110px + env(safe-area-inset-bottom, 0px)); }
  .mt-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .mt-teamrow { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .mt-teamrow > :first-child { grid-column: 1 / -1; }
  .mt-teamhead { display: none !important; }
}`

function Stat({ k, v, sub, tone, onClick }) {
  const C = onClick ? 'button' : 'div'
  return (
    <C type={onClick ? 'button' : undefined} onClick={onClick}
      style={{ ...card, padding: '12px 14px', textAlign: 'left', color: 'var(--text, #e8e8f0)', fontFamily: SANS, cursor: onClick ? 'pointer' : 'default', minWidth: 0 }}>
      <div style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted, #6b6d82)' }}>{k}</div>
      <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4, color: tone || 'inherit', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v}</div>
      {sub && <div style={{ fontSize: 11.5, color: 'var(--text-dim, #9394a8)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</div>}
    </C>
  )
}

function MeetingRow({ m, agenda, nameOf, onOpen }) {
  const live = m.status === 'live'
  const today = dayDiff(m.starts_at) === 0
  return (
    <button type="button" onClick={onOpen}
      style={{ display: 'flex', gap: 14, alignItems: 'center', width: '100%', textAlign: 'left', padding: '13px 16px', background: 'none', border: 'none', borderBottom: '1px solid var(--border, #2e3040)',
               color: 'var(--text, #e8e8f0)', cursor: 'pointer', fontFamily: SANS, WebkitTapHighlightColor: 'transparent' }}>
      <span style={{ width: 78, flexShrink: 0 }}>
        <span style={{ display: 'block', fontFamily: MONO, fontSize: 11, fontWeight: 700, color: today ? 'var(--accent, #c8963e)' : 'var(--text-dim, #9394a8)' }}>{dayText(m.starts_at)}</span>
        <span style={{ display: 'block', fontSize: 14, fontWeight: 600, marginTop: 2 }}>{timeText(m.starts_at)}</span>
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.title}</span>
        <span style={{ display: 'block', fontSize: 12, color: 'var(--text-dim, #9394a8)', marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {kindLabel(m.kind)} · {m.duration_min} min · {agenda ? `${agenda} on the agenda` : 'no agenda yet'} · {m.attendees.slice(0, 5).map(nameOf).join(', ')}{m.attendees.length > 5 ? ` +${m.attendees.length - 5}` : ''}
        </span>
      </span>
      {live && <Pill tone="var(--green, #6f9a7e)" solid>LIVE</Pill>}
      <span aria-hidden="true" style={{ color: 'var(--text-muted, #6b6d82)' }}>›</span>
    </button>
  )
}

export default function Meetings() {
  const navigate = useNavigate()
  const { session } = useAuth()
  const me = (session?.user?.email || '').toLowerCase()
  const [params, setParams] = useSearchParams()
  const tab = TABS.some(t => t[0] === params.get('tab')) ? params.get('tab') : 'upcoming'
  const openTaskId = params.get('task')
  const team = useTeam()
  const nameOf = useMemo(() => makeNameOf(team), [team])

  const [d, setD] = useState(null)
  const [err, setErr] = useState(null)
  const [form, setForm] = useState(null)        // { mode, row }
  const [newTask, setNewTask] = useState(false)

  const fetchAll = useCallback(() => {
    const from = new Date(); from.setHours(0, 0, 0, 0)
    return Promise.all([
      supabase.from('meetings').select('*').in('status', ['scheduled', 'live']).gte('starts_at', new Date(from.getTime() - 864e5).toISOString()).order('starts_at').limit(60),
      supabase.from('meeting_series').select('*').order('weekday').order('start_time'),
      supabase.from('team_tasks').select('*').order('created_at', { ascending: false }).limit(1000),
      supabase.from('meetings').select('*').eq('status', 'done').order('starts_at', { ascending: false }).limit(200),
      supabase.from('meeting_decisions').select('*, meetings(id, title, starts_at)').order('created_at', { ascending: false }).limit(500),
      supabase.from('meeting_agenda_items').select('meeting_id'),
      supabase.rpc('meeting_team_stats'),
    ])
  }, [])
  const apply = useCallback((r) => {
    const bad = r.find(x => x.error)
    setErr(bad ? bad.error.message : null)
    const counts = {}
    for (const a of r[5].data || []) counts[a.meeting_id] = (counts[a.meeting_id] || 0) + 1
    setD({ upcoming: r[0].data || [], series: r[1].data || [], tasks: r[2].data || [], past: r[3].data || [], decisions: r[4].data || [], counts, stats: r[6].data || [] })
  }, [])
  const reload = useCallback(() => fetchAll().then(apply), [fetchAll, apply])
  useEffect(() => {
    let alive = true
    fetchAll().then(r => { if (alive) apply(r) })
    const ch = supabase.channel('meetings-hub')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_tasks' }, () => fetchAll().then(r => { if (alive) apply(r) }))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'meetings' }, () => fetchAll().then(r => { if (alive) apply(r) }))
      .subscribe()
    return () => { alive = false; supabase.removeChannel(ch) }
  }, [fetchAll, apply])

  const setTab = (t, extra = {}) => {
    const p = new URLSearchParams()
    if (t !== 'upcoming') p.set('tab', t)
    for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v)
    setParams(p, { replace: true })
  }
  const openTask = (id) => { const p = new URLSearchParams(params); p.set('task', id); setParams(p) }
  const closeTask = () => { const p = new URLSearchParams(params); p.delete('task'); setParams(p, { replace: true }) }

  const tasks = useMemo(() => d?.tasks || [], [d])
  const mine = tasks.filter(t => t.assigned_to === me && isActive(t))
  const overdueAll = tasks.filter(isOverdue)
  const blockedAll = tasks.filter(t => t.status === 'blocked')
  const next = (d?.upcoming || []).find(m => stillOn(m))

  return (
    <div style={{ minHeight: '100svh', background: 'var(--bg, #16171f)', color: 'var(--text, #e8e8f0)', fontFamily: SANS }}>
      <style>{CSS}</style>
      <AppHeader />
      <main className="mt-wrap">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, marginRight: 'auto' }}>Meetings</h1>
          <button type="button" style={btn()} onClick={() => setNewTask(true)}>+ Task</button>
          <button type="button" style={btn('primary')} onClick={() => setForm({ mode: 'meeting' })}>+ Meeting</button>
        </div>
        <p style={{ margin: '4px 0 14px', fontSize: 12.5, color: 'var(--text-dim, #9394a8)' }}>Agendas drafted from Pulse, property context on the table, and every decision followed through as a task.</p>
        <ErrorNote>{err}</ErrorNote>

        <div className="mt-stats">
          <Stat k="Next meeting" v={next ? (next.status === 'live' ? 'Live now' : `${dayText(next.starts_at)} ${timeText(next.starts_at)}`) : '—'} sub={next ? next.title : 'nothing scheduled'}
            tone={next?.status === 'live' ? 'var(--green, #6f9a7e)' : undefined} onClick={next ? () => navigate(`/meetings/${next.id}`) : undefined} />
          <Stat k="With me" v={d ? mine.length : '…'} sub={mine.filter(isOverdue).length ? `${mine.filter(isOverdue).length} overdue` : 'open tasks'} tone={mine.some(isOverdue) ? 'var(--red, #b0645b)' : undefined} onClick={() => setTab('tasks', { scope: 'mine' })} />
          <Stat k="Overdue · team" v={d ? overdueAll.length : '…'} sub="past their TAT" tone={overdueAll.length ? 'var(--red, #b0645b)' : undefined} onClick={() => setTab('tasks', { scope: 'all', show: 'overdue' })} />
          <Stat k="Blocked · team" v={d ? blockedAll.length : '…'} sub="need a decision" tone={blockedAll.length ? 'var(--accent, #c8963e)' : undefined} onClick={() => setTab('tasks', { scope: 'all', show: 'blocked' })} />
        </div>

        <div className="mt-tabs" role="tablist" style={{ margin: '16px 0 14px', borderBottom: '1px solid var(--border, #2e3040)' }}>
          {TABS.map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              style={{ minHeight: 40, padding: '0 14px', background: 'none', border: 'none', borderBottom: `2px solid ${tab === k ? 'var(--accent, #c8963e)' : 'transparent'}`, marginBottom: -1,
                       color: tab === k ? 'var(--text, #e8e8f0)' : 'var(--text-dim, #9394a8)', fontFamily: MONO, fontSize: 12, fontWeight: tab === k ? 700 : 500, cursor: 'pointer', whiteSpace: 'nowrap' }}>
              {l}{k === 'tasks' && d ? ` · ${tasks.filter(isActive).length}` : ''}
            </button>
          ))}
        </div>

        {!d && <div style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)', padding: 20 }}>Loading…</div>}
        {d && tab === 'upcoming' && <Upcoming d={d} nameOf={nameOf} navigate={navigate} setForm={setForm} mine={mine} openTask={openTask} />}
        {d && tab === 'tasks' && <Tasks tasks={tasks} me={me} team={team} nameOf={nameOf} params={params} setParams={setParams} openTask={openTask} onNew={() => setNewTask(true)} />}
        {d && tab === 'past' && <Past d={d} navigate={navigate} />}
        {d && tab === 'team' && <Team stats={d.stats} onPerson={(email) => setTab('tasks', { scope: 'all', who: email })} />}
      </main>

      {form && <MeetingForm mode={form.mode} row={form.row} team={team} me={me} onClose={() => setForm(null)}
        onSaved={(row) => { const f = form; setForm(null); reload(); if (row && f.mode === 'meeting' && !f.row) navigate(`/meetings/${row.id}`) }} />}
      {newTask && <TaskModal team={team} me={me} onClose={() => setNewTask(false)} onSaved={() => { setNewTask(false); reload() }} />}
      {openTaskId && <TaskDetail key={openTaskId} id={openTaskId} team={team} nameOf={nameOf} onClose={closeTask} onChanged={reload} />}
    </div>
  )
}

function Upcoming({ d, nameOf, navigate, setForm, mine, openTask }) {
  const list = d.upcoming.filter(m => stillOn(m, 36e5))
  const week = list.filter(m => dayDiff(m.starts_at) <= 7)
  const later = list.filter(m => dayDiff(m.starts_at) > 7)
  return (
    <div className="mt-cols">
      <div>
        <section style={{ ...card, overflow: 'hidden' }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border, #2e3040)', fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)' }}>THIS WEEK</div>
          {week.length === 0 && (
            <Empty title="Nothing scheduled this week">
              {d.series.length === 0 ? 'Set up your weekly meetings once and Pulse schedules them, drafts the agenda and reminds everyone.' : 'Create a meeting whenever one is needed.'}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 12, flexWrap: 'wrap' }}>
                <button type="button" style={btn('primary')} onClick={() => setForm({ mode: 'series' })}>+ Weekly meeting</button>
                <button type="button" style={btn()} onClick={() => setForm({ mode: 'meeting' })}>+ One-off meeting</button>
              </div>
            </Empty>
          )}
          {week.map(m => <MeetingRow key={m.id} m={m} agenda={d.counts[m.id]} nameOf={nameOf} onOpen={() => navigate(`/meetings/${m.id}`)} />)}
        </section>
        {later.length > 0 && (
          <section style={{ ...card, overflow: 'hidden', marginTop: 14 }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border, #2e3040)', fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)' }}>LATER</div>
            {later.map(m => <MeetingRow key={m.id} m={m} agenda={d.counts[m.id]} nameOf={nameOf} onOpen={() => navigate(`/meetings/${m.id}`)} />)}
          </section>
        )}
      </div>

      <div>
        <section style={{ ...card, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', padding: '8px 10px 8px 16px', borderBottom: '1px solid var(--border, #2e3040)' }}>
            <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)', flex: 1 }}>WEEKLY MEETINGS</span>
            <button type="button" style={btn('ghost', true)} onClick={() => setForm({ mode: 'series' })}>+ Add</button>
          </div>
          {d.series.length === 0 && <Empty title="No weekly meetings yet">Add each recurring meeting once.</Empty>}
          {d.series.map(s => (
            <button key={s.id} type="button" onClick={() => setForm({ mode: 'series', row: s })}
              style={{ display: 'flex', gap: 10, alignItems: 'center', width: '100%', textAlign: 'left', padding: '11px 16px', background: 'none', border: 'none', borderBottom: '1px solid var(--border, #2e3040)', color: 'var(--text, #e8e8f0)', cursor: 'pointer', fontFamily: SANS, opacity: s.active ? 1 : 0.55 }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 13.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title}</span>
                <span style={{ display: 'block', fontFamily: MONO, fontSize: 11, color: 'var(--text-dim, #9394a8)', marginTop: 2 }}>
                  {WEEKDAYS[s.weekday]}s · {timeText(`2000-01-01T${s.start_time}`)} · {s.attendees.length} people{s.active ? '' : ' · paused'}
                </span>
              </span>
              <span style={{ fontFamily: MONO, fontSize: 11, color: 'var(--text-muted, #6b6d82)' }}>edit</span>
            </button>
          ))}
        </section>

        <section style={{ ...card, overflow: 'hidden', marginTop: 14 }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border, #2e3040)', fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)' }}>WITH ME · {mine.length}</div>
          {mine.length === 0 && <Empty title="Nothing with you">Tasks people give you show up here.</Empty>}
          {sortTasks(mine).slice(0, 8).map(t => <TaskRow key={t.id} t={t} nameOf={nameOf} onOpen={openTask} compact />)}
        </section>
      </div>
    </div>
  )
}

function Tasks({ tasks, me, team, nameOf, params, setParams, openTask, onNew }) {
  const scope = params.get('scope') || 'mine'      // mine | asked | all
  const show = params.get('show') || 'active'      // active | blocked | overdue | done
  const who = params.get('who') || ''
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  const [sort, setSort] = useState('due')
  const set = (k, v) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); if (k === 'scope' && v !== 'all') p.delete('who'); setParams(p, { replace: true }) }

  const needle = q.trim().toLowerCase()
  const list = sortTasks(tasks.filter(t => {
    if (scope === 'mine' && t.assigned_to !== me) return false
    if (scope === 'asked' && !(t.requested_by === me && t.assigned_to !== me)) return false
    if (scope === 'all' && who && t.assigned_to !== who) return false
    if (show === 'active' && !isActive(t)) return false
    if (show === 'blocked' && t.status !== 'blocked') return false
    if (show === 'overdue' && !isOverdue(t)) return false
    if (show === 'done' && t.status !== 'done' && t.status !== 'cancelled') return false
    if (kind && t.kind !== kind) return false
    if (needle && !`${t.title} ${t.detail || ''} ${t.pid || ''} t-${t.ref} ${nameOf(t.assigned_to)} ${nameOf(t.requested_by)}`.toLowerCase().includes(needle)) return false
    return true
  }), show === 'done' ? 'newest' : sort)

  const count = (fn) => tasks.filter(fn).length
  const inScope = (t) => scope === 'mine' ? t.assigned_to === me : scope === 'asked' ? (t.requested_by === me && t.assigned_to !== me) : (!who || t.assigned_to === who)
  return (
    <section style={{ ...card, overflow: 'hidden' }}>
      <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border, #2e3040)', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <Chip on={scope === 'mine'} onClick={() => set('scope', 'mine')}>With me · {count(t => t.assigned_to === me && isActive(t))}</Chip>
          <Chip on={scope === 'asked'} onClick={() => set('scope', 'asked')}>I asked for · {count(t => t.requested_by === me && t.assigned_to !== me && isActive(t))}</Chip>
          <Chip on={scope === 'all'} onClick={() => set('scope', 'all')}>Everyone · {count(isActive)}</Chip>
          {scope === 'all' && (
            <select aria-label="Person" style={{ ...input, width: 'auto', minHeight: 32, padding: '0 8px', fontSize: 12 }} value={who} onChange={e => set('who', e.target.value)}>
              <option value="">Anyone</option>
              {team.map(p => <option key={p.email} value={p.email}>{p.name}</option>)}
            </select>
          )}
          <button type="button" style={{ ...btn('primary', true), marginLeft: 'auto' }} onClick={onNew}>+ New</button>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <Chip on={show === 'active'} onClick={() => set('show', '')}>Open</Chip>
          <Chip on={show === 'overdue'} tone="var(--red, #b0645b)" onClick={() => set('show', 'overdue')}>Overdue · {count(t => inScope(t) && isOverdue(t))}</Chip>
          <Chip on={show === 'blocked'} tone="var(--red, #b0645b)" onClick={() => set('show', 'blocked')}>Blocked · {count(t => inScope(t) && t.status === 'blocked')}</Chip>
          <Chip on={show === 'done'} tone="var(--green, #6f9a7e)" onClick={() => set('show', 'done')}>Done</Chip>
          <select aria-label="Type" style={{ ...input, width: 'auto', minHeight: 32, padding: '0 8px', fontSize: 12 }} value={kind} onChange={e => setKind(e.target.value)}>
            <option value="">All types</option>
            {TASK_KINDS.map(k => <option key={k.key} value={k.key}>{k.label}s</option>)}
          </select>
          <select aria-label="Sort" style={{ ...input, width: 'auto', minHeight: 32, padding: '0 8px', fontSize: 12 }} value={sort} onChange={e => setSort(e.target.value)}>
            <option value="due">Soonest due</option>
            <option value="priority">Priority</option>
            <option value="newest">Newest</option>
          </select>
          <input aria-label="Search tasks" placeholder="Search title, PID, person…" style={{ ...input, flex: '1 1 180px', minHeight: 32, padding: '4px 10px', fontSize: 13 }} value={q} onChange={e => setQ(e.target.value)} />
        </div>
      </div>
      {list.length === 0 && (
        <Empty title={tasks.length === 0 ? 'No tasks yet' : 'Nothing here'}>
          {tasks.length === 0 ? 'Log a task, issue or request to anyone on the team and set when you need it by. They are notified and Pulse chases the deadline.' : 'Try a different filter.'}
        </Empty>
      )}
      {list.map(t => <TaskRow key={t.id} t={t} nameOf={nameOf} onOpen={openTask} />)}
      {list.length > 0 && <div style={{ padding: '8px 14px', fontFamily: MONO, fontSize: 11, color: 'var(--text-muted, #6b6d82)' }}>{list.length} shown</div>}
    </section>
  )
}

function Past({ d, navigate }) {
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const meetings = d.past.filter(m => !needle || `${m.title} ${m.notes || ''} ${m.summary || ''}`.toLowerCase().includes(needle))
  const decisions = d.decisions.filter(x => !needle || `${x.body} ${x.pid || ''} ${x.meetings?.title || ''}`.toLowerCase().includes(needle))
  const decCount = {}
  for (const x of d.decisions) decCount[x.meeting_id] = (decCount[x.meeting_id] || 0) + 1
  const taskCount = {}
  for (const t of d.tasks) if (t.meeting_id) taskCount[t.meeting_id] = (taskCount[t.meeting_id] || 0) + 1
  return (
    <>
      <input aria-label="Search past meetings and decisions" placeholder="Search meetings and decisions — a PID, a name, a word…" style={{ ...input, marginBottom: 14 }} value={q} onChange={e => setQ(e.target.value)} />
      <div className="mt-cols">
        <section style={{ ...card, overflow: 'hidden' }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border, #2e3040)', fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)' }}>MEETINGS HELD · {meetings.length}</div>
          {meetings.length === 0 && <Empty title={d.past.length ? 'No match' : 'No meetings held yet'}>{d.past.length ? '' : 'Once a meeting is ended it stays here with its notes, decisions and tasks.'}</Empty>}
          {meetings.map(m => (
            <button key={m.id} type="button" onClick={() => navigate(`/meetings/${m.id}`)}
              style={{ display: 'flex', gap: 12, alignItems: 'center', width: '100%', textAlign: 'left', padding: '12px 16px', background: 'none', border: 'none', borderBottom: '1px solid var(--border, #2e3040)', color: 'var(--text, #e8e8f0)', cursor: 'pointer', fontFamily: SANS }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 14, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.title}</span>
                <span style={{ display: 'block', fontFamily: MONO, fontSize: 11, color: 'var(--text-dim, #9394a8)', marginTop: 3 }}>
                  {dayText(m.starts_at)} · {decCount[m.id] || 0} decisions · {taskCount[m.id] || 0} tasks
                </span>
              </span>
              <span aria-hidden="true" style={{ color: 'var(--text-muted, #6b6d82)' }}>›</span>
            </button>
          ))}
        </section>
        <section style={{ ...card, overflow: 'hidden' }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border, #2e3040)', fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)' }}>DECISIONS · {decisions.length}</div>
          {decisions.length === 0 && <Empty title={d.decisions.length ? 'No match' : 'No decisions recorded yet'}>{d.decisions.length ? '' : 'Decisions written down in a meeting are kept here and on the property.'}</Empty>}
          {decisions.slice(0, 100).map(x => (
            <div key={x.id} style={{ padding: '11px 16px', borderBottom: '1px solid var(--border, #2e3040)' }}>
              <div style={{ fontSize: 13.5, lineHeight: 1.45, wordBreak: 'break-word' }}>{x.body}</div>
              <div style={{ fontFamily: MONO, fontSize: 11, color: 'var(--text-muted, #6b6d82)', marginTop: 4, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {x.pid && <Link to={`/properties/${x.pid}`} style={{ color: 'var(--accent, #c8963e)' }}>PID {x.pid}</Link>}
                {x.meetings && <Link to={`/meetings/${x.meetings.id}`} style={{ color: 'var(--text-dim, #9394a8)' }}>{x.meetings.title}</Link>}
                <span>{relTime(x.created_at)}</span>
              </div>
            </div>
          ))}
        </section>
      </div>
    </>
  )
}

function TeamCell({ k, children, tone }) {
  return (
    <span style={{ fontFamily: MONO, fontSize: 12.5, textAlign: 'right', color: tone || 'var(--text, #e8e8f0)' }}>
      <span className="mt-teamlabel" style={{ display: 'none' }}>{k}</span>{children}
    </span>
  )
}

function Team({ stats, onPerson }) {
  const head = { fontFamily: MONO, fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-muted, #6b6d82)', textAlign: 'right', textTransform: 'uppercase' }
  const anyTasks = stats.some(s => s.open || s.blocked || s.done_30d)
  return (
    <section style={{ ...card, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--border, #2e3040)' }}>
        <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)', flex: 1 }}>WHO IS CARRYING WHAT · LAST 30 DAYS</span>
        <Link to="/team/load" style={{ fontFamily: MONO, fontSize: 11.5, color: 'var(--accent, #c8963e)' }}>Team load ›</Link>
      </div>
      <div className="mt-teamrow mt-teamhead" style={{ padding: '8px 16px', borderBottom: '1px solid var(--border, #2e3040)' }}>
        <span style={{ ...head, textAlign: 'left' }}>Person</span>
        <span style={head}>Open</span><span style={head}>Overdue</span><span style={head}>Blocked</span><span style={head}>Done</span><span style={head}>On time</span><span style={head}>Properties</span><span style={head}>Setups 7d</span>
      </div>
      {stats.length === 0 && <Empty title="No team to show" />}
      {stats.map(s => {
        const pct = s.done_30d ? Math.round((s.on_time_30d / s.done_30d) * 100) : null
        const L = TeamCell
        return (
          <button key={s.email} type="button" className="mt-teamrow" onClick={() => onPerson(s.email)}
            style={{ width: '100%', padding: '12px 16px', background: 'none', border: 'none', borderBottom: '1px solid var(--border, #2e3040)', color: 'var(--text, #e8e8f0)', cursor: 'pointer', fontFamily: SANS, textAlign: 'left' }}>
            <span style={{ minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 13.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
              <span style={{ display: 'block', fontFamily: MONO, fontSize: 10.5, color: 'var(--text-muted, #6b6d82)', marginTop: 2 }}>
                {s.job === 'setup_ops' ? 'setup ops · ' : ''}{s.waiting_on_others ? `waiting on others for ${s.waiting_on_others}` : 'not waiting on anyone'}{s.avg_close_hours != null ? ` · closes in ~${s.avg_close_hours < 24 ? `${s.avg_close_hours}h` : `${Math.round(s.avg_close_hours / 24)}d`}` : ''}
              </span>
            </span>
            <L k="Open">{s.open}</L>
            <L k="Overdue" tone={s.overdue ? 'var(--red, #b0645b)' : undefined}>{s.overdue}</L>
            <L k="Blocked" tone={s.blocked ? 'var(--accent, #c8963e)' : undefined}>{s.blocked}</L>
            <L k="Done">{s.done_30d}</L>
            <L k="On time" tone={pct != null && pct < 70 ? 'var(--red, #b0645b)' : pct != null ? 'var(--green, #6f9a7e)' : 'var(--text-muted, #6b6d82)'}>{pct != null ? `${pct}%` : '—'}</L>
            <L k="Properties">{s.properties}</L>
            <L k="Setups 7d">{s.setups_7d}</L>
          </button>
        )
      })}
      <style>{`@media (max-width: 640px) { .mt-teamrow .mt-teamlabel { display: block !important; font-size: 9.5px; color: var(--text-muted, #6b6d82); text-transform: uppercase; letter-spacing: 0.06em; } .mt-teamrow > span { text-align: left !important; } }`}</style>
      {!anyTasks && stats.length > 0 && <div style={{ padding: '10px 16px', fontSize: 12, color: 'var(--text-dim, #9394a8)' }}>Task numbers fill in as the team starts logging tasks here. Properties and setups are live from Pulse.</div>}
    </section>
  )
}
