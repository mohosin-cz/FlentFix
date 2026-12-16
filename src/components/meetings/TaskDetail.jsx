import { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { relTime } from '../alerts/useNotifications'
import { STATUS, PRIORITIES, TAT_PRESETS, priorityOf, dueInfo, whenText, toLocalInput, fromLocalInput } from '../../utils/meetings'
import { MONO, input, label, btn } from './kit'
import { Modal, Chip, Pill, ErrorNote } from './ui'

// One task: its state, who has it, the deadline, and the conversation.
// Anyone on the team can move it — the history says who did.
export default function TaskDetail({ id, team, nameOf, onClose, onChanged }) {
  const [t, setT] = useState(null)
  const [events, setEvents] = useState([])
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const [blocking, setBlocking] = useState(false)
  const [reason, setReason] = useState('')
  const [comment, setComment] = useState('')
  const [editDue, setEditDue] = useState(false)

  const fetchAll = useCallback(() => Promise.all([
    supabase.from('team_tasks').select('*, meetings(id, title)').eq('id', id).maybeSingle(),
    supabase.from('team_task_events').select('*').eq('task_id', id).order('at'),
  ]), [id])
  const apply = useCallback(([a, b]) => {
    if (a.error || !a.data) { setErr(a.error?.message || 'This task no longer exists'); return }
    setT(a.data); setEvents(b.data || [])
  }, [])
  useEffect(() => {
    let alive = true
    fetchAll().then(r => { if (alive) apply(r) })
    return () => { alive = false }
  }, [fetchAll, apply])

  const patch = async (p) => {
    setBusy(true); setErr(null)
    const { error } = await supabase.from('team_tasks').update(p).eq('id', id)
    if (error) setErr(error.message)
    else { apply(await fetchAll()); onChanged?.() }
    setBusy(false)
  }
  const addComment = async () => {
    const note = comment.trim()
    if (!note) return
    setBusy(true); setErr(null)
    const { error } = await supabase.from('team_task_events').insert({ task_id: id, kind: 'comment', note })
    if (error) setErr(error.message)
    else { setComment(''); apply(await fetchAll()); onChanged?.() }
    setBusy(false)
  }

  if (!t) return <Modal title="Task" onClose={onClose}><div style={{ padding: '24px 0', fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)' }}>{err || 'Loading…'}</div></Modal>

  const st = STATUS[t.status]
  const due = dueInfo(t)
  const active = t.status !== 'done' && t.status !== 'cancelled'
  const eventLine = (e) => {
    if (e.kind === 'created') return `created it for ${nameOf(e.new_value)}`
    if (e.kind === 'reassigned') return `moved it from ${nameOf(e.old_value)} to ${nameOf(e.new_value)}`
    if (e.kind === 'status') return `${STATUS[e.old_value]?.label || e.old_value} → ${STATUS[e.new_value]?.label || e.new_value}${e.note ? ` — ${e.note}` : ''}`
    if (e.kind === 'due') return `deadline ${e.old_value || 'none'} → ${e.new_value || 'none'}`
    if (e.kind === 'priority') return `priority ${e.old_value} → ${e.new_value}`
    return ''
  }

  return (
    <Modal title={`T-${t.ref} · ${t.kind}`} onClose={onClose} width={620}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 14 }}>
        <Pill tone={st.tone} solid={t.status === 'blocked'}>{st.label}</Pill>
        <Pill tone={priorityOf(t.priority).tone}>{priorityOf(t.priority).label}</Pill>
        {due && <span style={{ fontFamily: MONO, fontSize: 11.5, fontWeight: 700, color: due.tone }}>{due.text}</span>}
        {t.pid && <Link to={`/properties/${t.pid}`} style={{ fontFamily: MONO, fontSize: 11.5, color: 'var(--accent, #c8963e)' }}>PID {t.pid} ›</Link>}
      </div>
      <h3 style={{ margin: '12px 0 4px', fontSize: 18, fontWeight: 600, lineHeight: 1.35, wordBreak: 'break-word' }}>{t.title}</h3>
      {t.detail && <p style={{ margin: '0 0 6px', fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim, #9394a8)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{t.detail}</p>}
      <div style={{ fontSize: 12.5, color: 'var(--text-dim, #9394a8)', lineHeight: 1.6 }}>
        <b style={{ color: 'var(--text, #e8e8f0)' }}>{nameOf(t.requested_by)}</b> asked <b style={{ color: 'var(--text, #e8e8f0)' }}>{nameOf(t.assigned_to)}</b> · {relTime(t.created_at)}
        {t.meetings && <> · from <Link to={`/meetings/${t.meetings.id}`} style={{ color: 'var(--accent, #c8963e)' }}>{t.meetings.title}</Link></>}
        {t.due_at && <> · due {whenText(t.due_at)}</>}
      </div>
      {t.status === 'blocked' && t.blocked_reason && (
        <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 9, border: '1px solid rgba(176,100,91,0.35)', background: 'rgba(176,100,91,0.09)', fontSize: 13, lineHeight: 1.5 }}>
          <b>Blocked:</b> {t.blocked_reason}
        </div>
      )}
      <ErrorNote>{err}</ErrorNote>

      {/* moves */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
        {t.status === 'open' && <button type="button" style={btn()} disabled={busy} onClick={() => patch({ status: 'in_progress' })}>Start</button>}
        {active && <button type="button" style={btn('primary')} disabled={busy} onClick={() => patch({ status: 'done' })}>Mark done</button>}
        {active && t.status !== 'blocked' && <button type="button" style={btn('danger')} disabled={busy} onClick={() => setBlocking(v => !v)}>Flag a blocker</button>}
        {t.status === 'blocked' && <button type="button" style={btn()} disabled={busy} onClick={() => patch({ status: 'in_progress' })}>Unblocked</button>}
        {!active && <button type="button" style={btn()} disabled={busy} onClick={() => patch({ status: 'open' })}>Reopen</button>}
        {active && <button type="button" style={btn('ghost')} disabled={busy} onClick={() => patch({ status: 'cancelled' })}>Cancel task</button>}
      </div>
      {blocking && (
        <div style={{ marginTop: 10 }}>
          <input autoFocus style={input} value={reason} maxLength={300} placeholder="What is blocking it? (e.g. landlord has not shared keys)"
            onChange={e => setReason(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && reason.trim()) { patch({ status: 'blocked', blocked_reason: reason.trim() }); setBlocking(false); setReason('') } }} />
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" style={{ ...btn('danger'), opacity: reason.trim() ? 1 : 0.5 }} disabled={!reason.trim() || busy}
              onClick={() => { patch({ status: 'blocked', blocked_reason: reason.trim() }); setBlocking(false); setReason('') }}>Mark blocked</button>
            <span style={{ fontSize: 12, color: 'var(--text-dim, #9394a8)', alignSelf: 'center' }}>{nameOf(t.requested_by)} is told, and it goes on the next meeting's agenda.</span>
          </div>
        </div>
      )}

      {active && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 180px' }}>
            <label style={label} htmlFor="td-who">With</label>
            <select id="td-who" style={input} value={t.assigned_to} disabled={busy} onChange={e => patch({ assigned_to: e.target.value })}>
              {!team.some(p => p.email === t.assigned_to) && <option value={t.assigned_to}>{nameOf(t.assigned_to)}</option>}
              {team.map(p => <option key={p.email} value={p.email}>{p.name}</option>)}
            </select>
          </div>
          <div style={{ flex: '1 1 180px' }}>
            <span style={label}>Priority</span>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              {PRIORITIES.map(p => <Chip key={p.key} on={t.priority === p.key} tone={p.tone} onClick={() => t.priority !== p.key && patch({ priority: p.key })}>{p.label}</Chip>)}
            </div>
          </div>
        </div>
      )}
      {active && (
        <>
          <span style={label}>Deadline</span>
          {!editDue
            ? <button type="button" style={btn(undefined, true)} onClick={() => setEditDue(true)}>{t.due_at ? `${whenText(t.due_at)} · change` : 'Set a deadline'}</button>
            : (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {TAT_PRESETS.map(p => <Chip key={p.label} on={false} onClick={() => { patch({ due_at: p.at().toISOString() }); setEditDue(false) }}>{p.label}</Chip>)}
                <input type="datetime-local" aria-label="Deadline" style={{ ...input, maxWidth: 230, minHeight: 34 }} defaultValue={toLocalInput(t.due_at)}
                  onBlur={e => { const v = fromLocalInput(e.target.value); if (v && v !== t.due_at) { patch({ due_at: v }); setEditDue(false) } }} />
                {t.due_at && <button type="button" style={btn('ghost', true)} onClick={() => { patch({ due_at: null }); setEditDue(false) }}>Remove</button>}
              </div>
            )}
        </>
      )}

      {/* history + comments */}
      <span style={label}>Activity</span>
      <div style={{ borderTop: '1px solid var(--border, #2e3040)' }}>
        {events.map(e => (
          <div key={e.id} style={{ display: 'flex', gap: 10, padding: '9px 0', borderBottom: '1px solid var(--border, #2e3040)', alignItems: 'baseline' }}>
            <span style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 1.5, wordBreak: 'break-word' }}>
              <b>{nameOf(e.by)}</b>{' '}
              {e.kind === 'comment'
                ? <span style={{ whiteSpace: 'pre-wrap' }}>{e.note}</span>
                : <span style={{ color: 'var(--text-dim, #9394a8)' }}>{eventLine(e)}</span>}
            </span>
            <span style={{ fontFamily: MONO, fontSize: 10.5, color: 'var(--text-muted, #6b6d82)', flexShrink: 0 }}>{relTime(e.at)}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <input style={input} value={comment} maxLength={2000} placeholder="Add an update or a question…" aria-label="Comment"
          onChange={e => setComment(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addComment() }} />
        <button type="button" style={{ ...btn(), opacity: comment.trim() ? 1 : 0.5 }} disabled={!comment.trim() || busy} onClick={addComment}>Post</button>
      </div>
    </Modal>
  )
}
