import { useState, useEffect, useCallback, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { isOverdue, dueInfo, sortTasks, priorityOf } from '../../utils/meetings'
import { MONO, card, btn, useTeam, makeNameOf } from '../meetings/kit'

// Tasks on Home — what is with this person and what they are waiting on from
// others, soonest deadline first. Live. `who` is whose desk is on screen (an
// admin can open someone else's); `team` shows everyone's open work instead.
const OPEN = ['open', 'in_progress', 'blocked']

function Line({ t, label }) {
  const due = dueInfo(t)
  const pr = priorityOf(t.priority)
  return (
    <Link to={`/tasks?task=${t.id}`} style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '8px 14px', borderTop: '1px solid var(--border, #2e3040)', color: 'var(--text, #e8e8f0)', textDecoration: 'none', flexWrap: 'wrap' }}>
      <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: 4, flexShrink: 0, alignSelf: 'center', background: t.priority === 'high' || t.priority === 'urgent' ? pr.tone : 'transparent', border: `1.5px solid ${pr.tone}` }} />
      <span style={{ flex: '1 1 160px', minWidth: 0, fontSize: 13, lineHeight: 1.4, wordBreak: 'break-word' }}>{t.title}</span>
      <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', fontFamily: MONO, fontSize: 11, color: 'var(--text-dim, #9394a8)' }}>
        {t.pid && <span style={{ color: 'var(--accent, #c8963e)' }}>PID {t.pid}</span>}
        <span>{label}</span>
        {t.status === 'blocked' && <span style={{ color: 'var(--red, #b0645b)', fontWeight: 700 }}>blocked</span>}
        {t.status === 'in_progress' && <span style={{ color: 'var(--accent, #c8963e)' }}>in progress</span>}
        {due ? <span style={{ color: due.tone, fontWeight: 700 }}>{due.text}</span> : <span style={{ color: 'var(--text-muted, #6b6d82)' }}>no deadline</span>}
      </span>
    </Link>
  )
}

export default function HomeTasks({ who, me, team: teamScope }) {
  const team = useTeam()
  const nameOf = useMemo(() => makeNameOf(team), [team])
  const [tasks, setTasks] = useState(null)
  const [more, setMore] = useState(false)
  const self = who === me

  const load = useCallback(() => {
    if (!who) return
    let q = supabase.from('team_tasks').select('*').in('status', OPEN).limit(500)
    if (!teamScope) q = q.or(`assigned_to.eq.${who},requested_by.eq.${who}`)
    q.then(({ data }) => { if (data) setTasks(data) })
  }, [who, teamScope])
  useEffect(() => {
    load()
    const ch = supabase.channel(`home-tasks-${teamScope ? 'team' : who}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_tasks' }, () => load())
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [load, who, teamScope])

  const all = sortTasks(tasks || [])
  const withThem = teamScope ? all : all.filter(t => t.assigned_to === who)
  const asked = teamScope ? [] : all.filter(t => t.requested_by === who && t.assigned_to !== who)
  const late = all.filter(isOverdue).length
  const cap = more ? 50 : 5
  const whose = self ? 'you' : nameOf(who)
  const head = { padding: '8px 14px 6px', fontFamily: MONO, fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted, #6b6d82)', borderTop: '1px solid var(--border, #2e3040)' }

  return (
    <section style={{ ...card, overflow: 'hidden' }} aria-label="Tasks">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '10px 14px' }}>
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Tasks</h2>
        <span style={{ fontFamily: MONO, fontSize: 11, color: 'var(--text-dim, #9394a8)' }}>
          {tasks == null ? 'loading…' : teamScope ? `${all.length} open across the team` : `${withThem.length} with ${whose} · ${asked.length} ${self ? 'you are' : `${whose} is`} waiting on`}
        </span>
        {late > 0 && <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, color: 'var(--red, #b0645b)' }}>{late} overdue</span>}
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6 }}>
          <Link to={teamScope ? '/tasks?scope=all' : '/tasks'} style={{ ...btn('plain', true), textDecoration: 'none' }}>All tasks</Link>
          <Link to={self || teamScope ? '/tasks?new=1' : `/tasks?new=1&to=${encodeURIComponent(who)}`} style={{ ...btn('primary', true), textDecoration: 'none' }}>
            {self || teamScope ? '+ Task' : `+ Task for ${whose}`}
          </Link>
        </span>
      </div>

      {tasks != null && all.length === 0 && (
        <div style={{ padding: '10px 14px 14px', borderTop: '1px solid var(--border, #2e3040)', fontSize: 12.5, color: 'var(--text-dim, #9394a8)' }}>
          {teamScope ? 'No open tasks on the team.' : `Nothing open with ${whose}.`} Give a task to anyone with a deadline — they are notified and Pulse chases it.
        </div>
      )}

      {withThem.length > 0 && !teamScope && <div style={head}>With {whose}</div>}
      {withThem.slice(0, cap).map(t => <Line key={t.id} t={t} label={teamScope ? `${nameOf(t.assigned_to)}${t.requested_by !== t.assigned_to ? ` ← ${nameOf(t.requested_by)}` : ''}` : t.requested_by !== who ? `from ${nameOf(t.requested_by)}` : 'own'} />)}
      {asked.length > 0 && <div style={head}>{self ? 'You are' : `${whose} is`} waiting on</div>}
      {asked.slice(0, cap).map(t => <Line key={t.id} t={t} label={`with ${nameOf(t.assigned_to)}`} />)}
      {(withThem.length > 5 || asked.length > 5) && (
        <button type="button" onClick={() => setMore(m => !m)} style={{ ...btn('ghost', true), width: '100%', borderTop: '1px solid var(--border, #2e3040)', borderRadius: 0 }}>
          {more ? 'Show fewer' : `Show all ${withThem.length + asked.length}`}
        </button>
      )}
    </section>
  )
}
