import { useState, useEffect, useCallback, useMemo } from 'react'
import { useSearchParams, Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import AppHeader from '../components/AppHeader'
import { isActive, isOverdue, dayDiff } from '../utils/meetings'
import { MONO, SANS, card, btn, useTeam, makeNameOf } from '../components/meetings/kit'
import { ErrorNote } from '../components/meetings/ui'
import TaskBoard from '../components/meetings/TaskBoard'
import TaskModal from '../components/meetings/TaskModal'
import TaskDetail from '../components/meetings/TaskDetail'

// /tasks — work handed between Pulse users.
//   Anyone on the team gives a task to anyone (or to themselves), says when it
//   is needed by, and both sides watch it move here. The list is live: a change
//   made on one screen shows on every other without a refresh.
//   Pulse tells the person it was given to, chases the deadline (2 hours
//   before, then daily once overdue) and tells the asker when it is done.
// Same tasks as the Tasks tab in Meetings — one list, two doors.
//   ?task=<id> opens one · ?new=1 starts one · &to=<email> pre-picks the person

const CSS = `
.tk-wrap { max-width: 1080px; margin: 0 auto; padding: 18px 20px calc(110px + env(safe-area-inset-bottom, 0px)); }
.tk-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
@media (max-width: 640px) {
  .tk-wrap { padding: 14px 12px calc(110px + env(safe-area-inset-bottom, 0px)); }
  .tk-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}`

function Stat({ k, v, sub, tone, on, onClick }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={!!on}
      style={{ ...card, padding: '12px 14px', textAlign: 'left', color: 'var(--text, #e8e8f0)', fontFamily: SANS, cursor: 'pointer', minWidth: 0,
               borderColor: on ? 'var(--accent, #c8963e)' : 'var(--border, #2e3040)', WebkitTapHighlightColor: 'transparent' }}>
      <div style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted, #6b6d82)' }}>{k}</div>
      <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4, color: tone || 'inherit' }}>{v}</div>
      <div style={{ fontSize: 11.5, color: 'var(--text-dim, #9394a8)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</div>
    </button>
  )
}

export default function Tasks() {
  const { session } = useAuth()
  const me = (session?.user?.email || '').toLowerCase()
  const [params, setParams] = useSearchParams()
  const openTaskId = params.get('task')
  const adding = params.get('new') === '1'
  const team = useTeam()
  const nameOf = useMemo(() => makeNameOf(team), [team])
  const [tasks, setTasks] = useState(null)
  const [err, setErr] = useState(null)

  const load = useCallback(() =>
    supabase.from('team_tasks').select('*').order('created_at', { ascending: false }).limit(1000)
      .then(({ data, error }) => { setErr(error ? error.message : null); if (data) setTasks(data) }), [])
  useEffect(() => {
    load()
    const ch = supabase.channel('tasks-page')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_tasks' }, () => load())
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [load])

  const patch = (changes, replace = true) => {
    const p = new URLSearchParams(params)
    for (const [k, v] of Object.entries(changes)) { if (v) p.set(k, v); else p.delete(k) }
    setParams(p, { replace })
  }
  const view = (scope, show) => patch({ scope: scope === 'mine' ? '' : scope, show, who: '' })

  const all = tasks || []
  const mine = all.filter(t => t.assigned_to === me && isActive(t))
  const asked = all.filter(t => t.requested_by === me && t.assigned_to !== me && isActive(t))
  const dueToday = mine.filter(t => t.due_at && dayDiff(t.due_at) <= 0)
  const doneWeek = all.filter(t => t.status === 'done' && t.done_at && dayDiff(t.done_at) >= -6 && (t.assigned_to === me || t.requested_by === me))
  const scope = params.get('scope') || 'mine'
  const show = params.get('show') || 'active'
  const n = (list) => (tasks ? list.length : '…')

  return (
    <div style={{ minHeight: '100svh', background: 'var(--bg, #16171f)', color: 'var(--text, #e8e8f0)', fontFamily: SANS }}>
      <style>{CSS}</style>
      <AppHeader />
      <main className="tk-wrap">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, marginRight: 'auto' }}>Tasks</h1>
          <Link to="/meetings" style={{ ...btn(), textDecoration: 'none' }}>Meetings</Link>
          <button type="button" style={btn('primary')} onClick={() => patch({ new: '1' }, false)}>+ Task</button>
        </div>
        <p style={{ margin: '4px 0 14px', fontSize: 12.5, color: 'var(--text-dim, #9394a8)' }}>
          Give work to anyone on the team with a deadline. They are notified, Pulse chases the deadline, and you hear when it is done.
        </p>
        <ErrorNote>{err}</ErrorNote>

        <div className="tk-stats">
          <Stat k="With me" v={n(mine)} sub={mine.some(isOverdue) ? `${mine.filter(isOverdue).length} overdue` : 'open'} tone={mine.some(isOverdue) ? 'var(--red, #b0645b)' : undefined}
            on={scope === 'mine' && show === 'active'} onClick={() => view('mine', '')} />
          <Stat k="Due today or late" v={n(dueToday)} sub="with me" tone={dueToday.length ? 'var(--accent, #c8963e)' : undefined}
            on={scope === 'mine' && show === 'overdue'} onClick={() => view('mine', 'overdue')} />
          <Stat k="I asked for" v={n(asked)} sub={asked.some(isOverdue) ? `${asked.filter(isOverdue).length} overdue` : 'open with others'} tone={asked.some(isOverdue) ? 'var(--red, #b0645b)' : undefined}
            on={scope === 'asked' && show === 'active'} onClick={() => view('asked', '')} />
          <Stat k="Done this week" v={n(doneWeek)} sub="mine or asked by me" tone={doneWeek.length ? 'var(--green, #6f9a7e)' : undefined}
            on={show === 'done'} onClick={() => view(scope, 'done')} />
        </div>

        {tasks && <TaskBoard tasks={all} me={me} team={team} nameOf={nameOf} params={params} setParams={setParams}
          openTask={(id) => patch({ task: id }, false)} onNew={() => patch({ new: '1' }, false)} />}
        {!tasks && !err && <div style={{ ...card, padding: 24, fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)' }}>Loading tasks…</div>}
      </main>

      {adding && <TaskModal team={team} me={me} defaults={{ assigned_to: params.get('to') || undefined, pid: params.get('pid') || undefined }}
        onClose={() => patch({ new: '', to: '', pid: '' })} onSaved={() => { patch({ new: '', to: '', pid: '' }); load() }} />}
      {openTaskId && <TaskDetail key={openTaskId} id={openTaskId} team={team} nameOf={nameOf} onClose={() => patch({ task: '' })} onChanged={load} />}
    </div>
  )
}
