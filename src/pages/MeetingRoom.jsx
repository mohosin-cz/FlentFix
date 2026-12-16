import { useState, useEffect, useCallback, useMemo } from 'react'
import { useNavigate, useParams, Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import { useIsMobile } from '../hooks/useIsMobile'
import AppHeader from '../components/AppHeader'
import { relTime } from '../components/alerts/useNotifications'
import { SUGGESTION_GROUPS, kindLabel, whenText, recapText, sortTasks, isActive } from '../utils/meetings'
import { MONO, SANS, card, input, label, btn, useTeam, makeNameOf } from '../components/meetings/kit'
import { Pill, Empty, ErrorNote } from '../components/meetings/ui'
import TaskRow from '../components/meetings/TaskRow'
import TaskModal from '../components/meetings/TaskModal'
import TaskDetail from '../components/meetings/TaskDetail'
import MeetingForm from '../components/meetings/MeetingForm'
import PropertyContext from '../components/meetings/PropertyContext'

// /meetings/:id — one meeting, before, during and after.
//   left   the agenda: reorder, add, and "Suggested by Pulse" (carry-overs,
//          blockers, overdue tasks, properties going wrong, setups, new PIDs)
//   right  the item on the table: property context, notes, decisions, tasks
// Everyone in the room sees the same thing — changes arrive live.

const CSS = `
.mr-wrap { max-width: 1280px; margin: 0 auto; padding: 16px 20px calc(110px + env(safe-area-inset-bottom, 0px)); }
.mr-grid { display: grid; grid-template-columns: minmax(300px, 380px) minmax(0, 1fr); gap: 16px; align-items: start; }
@media (max-width: 900px) { .mr-grid { grid-template-columns: 1fr; } .mr-wrap { padding: 12px 12px calc(110px + env(safe-area-inset-bottom, 0px)); } }`

const ITEM_TONE = { pending: 'var(--text-muted, #6b6d82)', discussed: 'var(--green, #6f9a7e)', skipped: 'var(--text-muted, #6b6d82)', carried: 'var(--accent, #c8963e)' }
const KIND_TAG = { property: 'PROPERTY', task: 'TASK', blocker: 'BLOCKER', ticket: 'TICKET' }

function Elapsed({ since }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(id) }, [])
  const m = Math.max(0, Math.floor((now - new Date(since).getTime()) / 6e4))
  return <span>{m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`}</span>
}

// A textarea that saves when you leave it (and says so).
function AutoText({ value, onSave, placeholder, minHeight = 80, ariaLabel }) {
  const [v, setV] = useState(value || '')
  const [state, setState] = useState('')
  const [saved, setSaved] = useState(value || '')
  const commit = async () => {
    if (v === saved) return
    setState('saving')
    const ok = await onSave(v)
    if (ok) { setSaved(v); setState('saved') } else setState('failed')
  }
  return (
    <div>
      <textarea aria-label={ariaLabel} style={{ ...input, minHeight, resize: 'vertical', lineHeight: 1.5 }} value={v} placeholder={placeholder}
        onChange={e => { setV(e.target.value); setState('') }} onBlur={commit} />
      <div style={{ fontFamily: MONO, fontSize: 10.5, color: state === 'failed' ? 'var(--red, #b0645b)' : 'var(--text-muted, #6b6d82)', minHeight: 14, marginTop: 2 }}>
        {state === 'saving' ? 'saving…' : state === 'saved' ? 'saved' : state === 'failed' ? 'not saved — try again' : v !== saved ? 'saves when you click away' : ''}
      </div>
    </div>
  )
}

export default function MeetingRoom() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { session } = useAuth()
  const me = (session?.user?.email || '').toLowerCase()
  const phone = useIsMobile(900)
  const team = useTeam()
  const nameOf = useMemo(() => makeNameOf(team), [team])

  const [d, setD] = useState(null)
  const [err, setErr] = useState(null)
  const [sel, setSel] = useState(null)
  const [sugg, setSugg] = useState(null)
  const [showSugg, setShowSugg] = useState(false)
  const [newItem, setNewItem] = useState({ title: '', pid: '' })
  const [taskDefaults, setTaskDefaults] = useState(null)
  const [openTask, setOpenTask] = useState(null)
  const [editing, setEditing] = useState(false)
  const [decision, setDecision] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [ctxKey, setCtxKey] = useState(0)

  const fetchAll = useCallback(() => Promise.all([
    supabase.from('meetings').select('*').eq('id', id).maybeSingle(),
    supabase.from('meeting_agenda_items').select('*').eq('meeting_id', id).order('position'),
    supabase.from('meeting_decisions').select('*').eq('meeting_id', id).order('created_at'),
    supabase.from('team_tasks').select('*').eq('meeting_id', id).order('created_at'),
    supabase.rpc('meeting_agenda_suggestions', { p_meeting: id }),
  ]), [id])
  const apply = useCallback((r) => {
    if (r[0].error || !r[0].data) { setErr(r[0].error?.message || 'This meeting no longer exists.'); return }
    setErr(null)
    setD({ meeting: r[0].data, items: r[1].data || [], decisions: r[2].data || [], tasks: r[3].data || [] })
    setSugg(r[4].data || [])
    setCtxKey(k => k + 1)
  }, [])
  const reload = useCallback(() => fetchAll().then(apply), [fetchAll, apply])
  useEffect(() => {
    let alive = true
    const go = () => fetchAll().then(r => { if (alive) apply(r) })
    go()
    const ch = supabase.channel(`meeting:${id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'meeting_agenda_items', filter: `meeting_id=eq.${id}` }, go)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'meeting_decisions', filter: `meeting_id=eq.${id}` }, go)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'meetings', filter: `id=eq.${id}` }, go)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_tasks' }, go)
      .subscribe()
    return () => { alive = false; supabase.removeChannel(ch) }
  }, [id, fetchAll, apply])

  const run = async (q) => {
    setBusy(true)
    const { error } = await q
    setBusy(false)
    if (error) { setErr(error.message); return false }
    await reload()
    return true
  }

  if (!d) {
    return (
      <div style={{ minHeight: '100svh', background: 'var(--bg, #16171f)', color: 'var(--text, #e8e8f0)', fontFamily: SANS }}>
        <AppHeader />
        <main className="mr-wrap"><style>{CSS}</style>
          {err ? <><ErrorNote>{err}</ErrorNote><Link to="/meetings" style={{ color: 'var(--accent, #c8963e)', fontFamily: MONO, fontSize: 12 }}>‹ All meetings</Link></>
               : <div style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)', padding: 20 }}>Loading…</div>}
        </main>
      </div>
    )
  }

  const { meeting: m, items, decisions, tasks } = d
  const item = items.find(i => i.id === sel) || null
  const live = m.status === 'live', done = m.status === 'done', cancelled = m.status === 'cancelled'
  const discussed = items.filter(i => i.status === 'discussed').length
  const groups = {}
  for (const s of sugg || []) (groups[s.group] = groups[s.group] || []).push(s)
  const suggOpen = showSugg || (items.length === 0 && (sugg || []).length > 0 && !done)

  const addItem = (row) => run(supabase.from('meeting_agenda_items').insert({ meeting_id: id, ...row }))
  const addSuggestion = (s) => { setShowSugg(true); return addItem({ title: s.title, kind: s.kind, pid: s.pid, task_id: s.task_id, detail: s.detail, source: s.group === 'carryover' ? 'carryover' : 'auto', source_key: s.source_key }) }
  const addGroup = async (list) => {
    setShowSugg(true)
    setBusy(true)
    const base = items.reduce((mx, i) => Math.max(mx, i.position), 0)
    const { error } = await supabase.from('meeting_agenda_items').insert(list.map((s, k) => ({
      meeting_id: id, title: s.title, kind: s.kind, pid: s.pid, task_id: s.task_id, detail: s.detail,
      source: s.group === 'carryover' ? 'carryover' : 'auto', source_key: s.source_key, position: base + (k + 1) * 10,
    })))
    setBusy(false)
    if (error) setErr(error.message)
    reload()
  }
  const addManual = () => {
    const title = newItem.title.trim()
    if (!title) return
    const pid = newItem.pid.trim()
    addItem({ title, pid: pid || null, kind: pid ? 'property' : 'topic' })
    setNewItem({ title: '', pid: '' })
  }
  const move = async (i, dir) => {
    const j = i + dir
    if (j < 0 || j >= items.length) return
    setBusy(true)
    await Promise.all([
      supabase.from('meeting_agenda_items').update({ position: items[j].position }).eq('id', items[i].id),
      supabase.from('meeting_agenda_items').update({ position: items[i].position }).eq('id', items[j].id),
    ])
    setBusy(false)
    reload()
  }
  const setItem = (iid, p) => run(supabase.from('meeting_agenda_items').update(p).eq('id', iid))
  const markDiscussed = async (it) => {
    await setItem(it.id, { status: 'discussed' })
    const nxt = items.find(x => x.position > it.position && x.status === 'pending')
    if (nxt) setSel(nxt.id)
  }
  const addDecision = async () => {
    const body = decision.trim()
    if (body.length < 2) return
    const ok = await run(supabase.from('meeting_decisions').insert({ meeting_id: id, agenda_item_id: item?.id || null, pid: item?.pid || null, body }))
    if (ok) setDecision('')
  }
  const copyRecap = async () => {
    try {
      await navigator.clipboard.writeText(recapText({ meeting: m, items, decisions, tasks, nameOf }))
      setCopied(true); setTimeout(() => setCopied(false), 2500)
    } catch { setErr('Could not copy — your browser blocked the clipboard.') }
  }

  const itemTasks = item ? tasks.filter(t => t.agenda_item_id === item.id) : []
  const itemDecisions = item ? decisions.filter(x => x.agenda_item_id === item.id) : []
  const linkedTask = item?.task_id ? item.task_id : null

  // ── the agenda column ──────────────────────────────────────────────────────
  const agenda = (
    <div>
      <section style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 10px 10px 16px', borderBottom: '1px solid var(--border, #2e3040)' }}>
          <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)', flex: 1 }}>
            AGENDA{items.length ? ` · ${discussed}/${items.length}` : ''}
          </span>
          {!done && (sugg || []).length > 0 && (
            <button type="button" style={btn(suggOpen ? 'plain' : 'primary', true)} onClick={() => setShowSugg(v => !v)}>
              {suggOpen ? 'Hide suggestions' : `Suggested · ${sugg.length}`}
            </button>
          )}
        </div>
        {items.length > 0 && (
          <div style={{ height: 3, background: 'var(--border, #2e3040)' }}>
            <div style={{ height: 3, width: `${(discussed / items.length) * 100}%`, background: 'var(--green, #6f9a7e)', transition: 'width 200ms' }} />
          </div>
        )}

        {suggOpen && (
          <div style={{ borderBottom: '1px solid var(--border, #2e3040)', background: 'rgba(200,150,62,0.05)' }}>
            <div style={{ padding: '10px 16px 4px', fontSize: 12, color: 'var(--text-dim, #9394a8)', lineHeight: 1.5 }}>
              Pulse drafted this from what is open right now. Add what you want to cover.
            </div>
            {Object.entries(groups).map(([g, list]) => (
              <div key={g}>
                <div style={{ display: 'flex', alignItems: 'center', padding: '8px 10px 4px 16px' }}>
                  <span style={{ fontFamily: MONO, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--accent, #c8963e)', flex: 1 }}>{(SUGGESTION_GROUPS[g] || g).toUpperCase()} · {list.length}</span>
                  <button type="button" style={btn('ghost', true)} disabled={busy} onClick={() => addGroup(list)}>Add all</button>
                </div>
                {list.map(s => (
                  <div key={s.source_key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 10px 6px 16px' }}>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: 13, lineHeight: 1.4, wordBreak: 'break-word' }}>
                        {s.pid && <span style={{ fontFamily: MONO, fontSize: 11.5, color: 'var(--accent, #c8963e)', marginRight: 6 }}>{s.pid}</span>}{s.title}
                      </span>
                      {s.detail && <span style={{ display: 'block', fontSize: 11.5, color: 'var(--text-dim, #9394a8)', marginTop: 1, lineHeight: 1.4 }}>{s.detail}</span>}
                    </span>
                    <button type="button" style={btn(undefined, true)} disabled={busy} onClick={() => addSuggestion(s)} aria-label={`Add ${s.title}`}>+ Add</button>
                  </div>
                ))}
              </div>
            ))}
            <div style={{ height: 8 }} />
          </div>
        )}

        {items.length === 0 && !suggOpen && <Empty title="No agenda yet">Add what you want to cover{(sugg || []).length ? ', or open the suggestions' : ''}.</Empty>}
        {items.map((it, i) => (
          <div key={it.id} style={{ display: 'flex', alignItems: 'stretch', borderBottom: '1px solid var(--border, #2e3040)', background: sel === it.id ? 'var(--bg-input, #252731)' : 'transparent', borderLeft: `3px solid ${sel === it.id ? 'var(--accent, #c8963e)' : 'transparent'}` }}>
            <button type="button" onClick={() => setSel(it.id)} aria-current={sel === it.id ? 'true' : undefined}
              style={{ flex: 1, minWidth: 0, display: 'flex', gap: 10, alignItems: 'flex-start', padding: '11px 4px 11px 13px', textAlign: 'left', background: 'none', border: 'none', color: 'var(--text, #e8e8f0)', cursor: 'pointer', fontFamily: SANS, WebkitTapHighlightColor: 'transparent' }}>
              <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: 8, marginTop: 2, flexShrink: 0, border: `1.5px solid ${ITEM_TONE[it.status]}`, background: it.status === 'discussed' ? ITEM_TONE.discussed : 'transparent', color: '#16171f', fontSize: 11, lineHeight: '14px', textAlign: 'center', fontWeight: 700 }}>
                {it.status === 'discussed' ? '✓' : ''}
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 13.5, lineHeight: 1.4, fontWeight: 500, wordBreak: 'break-word', opacity: it.status === 'skipped' ? 0.5 : 1, textDecoration: it.status === 'skipped' ? 'line-through' : 'none' }}>
                  {it.pid && <span style={{ fontFamily: MONO, fontSize: 11.5, color: 'var(--accent, #c8963e)', marginRight: 6 }}>{it.pid}</span>}{it.title}
                </span>
                <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontFamily: MONO, fontSize: 10.5, color: 'var(--text-muted, #6b6d82)', marginTop: 3 }}>
                  {KIND_TAG[it.kind] && <span style={{ color: it.kind === 'blocker' ? 'var(--red, #b0645b)' : 'inherit' }}>{KIND_TAG[it.kind]}</span>}
                  {it.source === 'carryover' && <span>carried over</span>}
                  {it.status === 'carried' && <span style={{ color: 'var(--accent, #c8963e)' }}>→ next meeting</span>}
                  {tasks.filter(t => t.agenda_item_id === it.id).length > 0 && <span>{tasks.filter(t => t.agenda_item_id === it.id).length} task{tasks.filter(t => t.agenda_item_id === it.id).length === 1 ? '' : 's'}</span>}
                  {decisions.filter(x => x.agenda_item_id === it.id).length > 0 && <span>{decisions.filter(x => x.agenda_item_id === it.id).length} decided</span>}
                </span>
              </span>
            </button>
            {!done && (
              <span style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', paddingRight: 4 }}>
                <button type="button" aria-label="Move up" disabled={i === 0 || busy} onClick={() => move(i, -1)} style={{ width: 30, height: 22, background: 'none', border: 'none', color: 'var(--text-muted, #6b6d82)', cursor: 'pointer', opacity: i === 0 ? 0.25 : 1, fontSize: 11 }}>▲</button>
                <button type="button" aria-label="Move down" disabled={i === items.length - 1 || busy} onClick={() => move(i, 1)} style={{ width: 30, height: 22, background: 'none', border: 'none', color: 'var(--text-muted, #6b6d82)', cursor: 'pointer', opacity: i === items.length - 1 ? 0.25 : 1, fontSize: 11 }}>▼</button>
              </span>
            )}
          </div>
        ))}

        {!done && !cancelled && (
          <div style={{ display: 'flex', gap: 6, padding: 10, flexWrap: 'wrap' }}>
            <input aria-label="New agenda item" style={{ ...input, flex: '1 1 150px', minHeight: 38 }} placeholder="Add an agenda item…" value={newItem.title} maxLength={240}
              onChange={e => setNewItem(s => ({ ...s, title: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') addManual() }} />
            <input aria-label="PID for this item (optional)" style={{ ...input, flex: '0 0 76px', width: 76, minHeight: 38, fontFamily: MONO }} placeholder="PID" value={newItem.pid} maxLength={20}
              onChange={e => setNewItem(s => ({ ...s, pid: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') addManual() }} />
            <button type="button" style={{ ...btn(), minHeight: 38, opacity: newItem.title.trim() ? 1 : 0.5 }} disabled={!newItem.title.trim() || busy} onClick={addManual}>Add</button>
          </div>
        )}
      </section>

      <section style={{ ...card, padding: '12px 14px', marginTop: 14 }}>
        <span style={{ ...label, marginTop: 0 }}>Meeting notes</span>
        <AutoText key={`n-${m.id}`} ariaLabel="Meeting notes" value={m.notes} placeholder="Anything that does not belong to one agenda item."
          onSave={async (v) => { const { error } = await supabase.from('meetings').update({ notes: v }).eq('id', id); return !error }} />
      </section>

      <section style={{ ...card, overflow: 'hidden', marginTop: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', padding: '8px 10px 8px 16px', borderBottom: '1px solid var(--border, #2e3040)' }}>
          <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)', flex: 1 }}>TASKS FROM THIS MEETING · {tasks.length}</span>
          {!cancelled && <button type="button" style={btn('ghost', true)} onClick={() => setTaskDefaults({ meeting_id: id })}>+ Task</button>}
        </div>
        {tasks.length === 0 && <div style={{ padding: '12px 16px', fontSize: 12.5, color: 'var(--text-dim, #9394a8)' }}>Turn each action into a task with an owner and a deadline.</div>}
        {sortTasks(tasks).map(t => <TaskRow key={t.id} t={t} nameOf={nameOf} onOpen={setOpenTask} compact />)}
      </section>
    </div>
  )

  // ── the item on the table ──────────────────────────────────────────────────
  const panel = item && (
    <section style={{ ...card, padding: '16px 18px' }}>
      {phone && <button type="button" style={{ ...btn('ghost', true), marginLeft: -8, marginBottom: 6 }} onClick={() => setSel(null)}>‹ Agenda</button>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {KIND_TAG[item.kind] && <Pill tone={item.kind === 'blocker' ? 'var(--red, #b0645b)' : 'var(--text-dim, #9394a8)'}>{KIND_TAG[item.kind]}</Pill>}
        <Pill tone={ITEM_TONE[item.status]}>{item.status === 'carried' ? 'carried to next meeting' : item.status}</Pill>
      </div>
      <h2 style={{ margin: '10px 0 4px', fontSize: 19, fontWeight: 600, lineHeight: 1.35, wordBreak: 'break-word' }}>
        {item.pid && <span style={{ fontFamily: MONO, fontSize: 15, color: 'var(--accent, #c8963e)', marginRight: 8 }}>{item.pid}</span>}{item.title}
      </h2>
      {item.detail && <p style={{ margin: 0, fontSize: 13, color: 'var(--text-dim, #9394a8)', lineHeight: 1.5 }}>{item.detail}</p>}

      {!cancelled && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          {item.status !== 'discussed' && <button type="button" style={btn('primary')} disabled={busy} onClick={() => markDiscussed(item)}>✓ Discussed{items.some(x => x.position > item.position && x.status === 'pending') ? ' · next' : ''}</button>}
          {item.status !== 'pending' && !done && <button type="button" style={btn()} disabled={busy} onClick={() => setItem(item.id, { status: 'pending' })}>Back to pending</button>}
          {item.status === 'pending' && <button type="button" style={btn()} disabled={busy} onClick={() => setItem(item.id, { status: 'skipped' })}>Skip</button>}
          <button type="button" style={btn()} onClick={() => setTaskDefaults({ meeting_id: id, agenda_item_id: item.id, pid: item.pid || '' })}>+ Task</button>
          {linkedTask && <button type="button" style={btn()} onClick={() => setOpenTask(linkedTask)}>Open the task</button>}
          {!done && <button type="button" style={{ ...btn('ghost'), marginLeft: 'auto' }} disabled={busy} onClick={async () => { const ok = await run(supabase.from('meeting_agenda_items').delete().eq('id', item.id)); if (ok) setSel(null) }}>Remove</button>}
        </div>
      )}

      {item.pid && (
        <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border, #2e3040)' }}>
          <PropertyContext pid={item.pid} onOpenTask={setOpenTask} refreshKey={ctxKey} />
        </div>
      )}

      <span style={label}>Notes</span>
      <AutoText key={`i-${item.id}`} ariaLabel="Notes on this item" value={item.notes} placeholder="What was said…"
        onSave={async (v) => { const { error } = await supabase.from('meeting_agenda_items').update({ notes: v }).eq('id', item.id); if (!error) reload(); return !error }} />

      <span style={label}>Decisions</span>
      {itemDecisions.map(x => (
        <div key={x.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '7px 0', borderBottom: '1px solid var(--border, #2e3040)' }}>
          <span style={{ color: 'var(--green, #6f9a7e)', fontWeight: 700 }}>✓</span>
          <span style={{ flex: 1, fontSize: 13.5, lineHeight: 1.45, wordBreak: 'break-word' }}>{x.body}</span>
          <span style={{ fontFamily: MONO, fontSize: 10.5, color: 'var(--text-muted, #6b6d82)' }}>{nameOf(x.created_by)}</span>
          <button type="button" aria-label="Remove decision" style={{ ...btn('ghost', true), minWidth: 28, padding: 0 }} onClick={() => run(supabase.from('meeting_decisions').delete().eq('id', x.id))}>×</button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <input aria-label="New decision" style={input} placeholder="What was decided?" value={decision} maxLength={1000}
          onChange={e => setDecision(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addDecision() }} />
        <button type="button" style={{ ...btn(), opacity: decision.trim().length >= 2 ? 1 : 0.5 }} disabled={decision.trim().length < 2 || busy} onClick={addDecision}>Record</button>
      </div>

      {itemTasks.length > 0 && (
        <>
          <span style={label}>Tasks from this item</span>
          <div style={{ border: '1px solid var(--border, #2e3040)', borderRadius: 10, overflow: 'hidden' }}>
            {itemTasks.map(t => <TaskRow key={t.id} t={t} nameOf={nameOf} onOpen={setOpenTask} compact />)}
          </div>
        </>
      )}
    </section>
  )

  const overview = (
    <section style={{ ...card, padding: '18px 18px' }}>
      {done ? (
        <>
          <div style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--green, #6f9a7e)' }}>MEETING ENDED · {relTime(m.ended_at)}</div>
          <div style={{ fontSize: 15, marginTop: 8, lineHeight: 1.6 }}>
            {discussed} of {items.length} items discussed · {decisions.length} decision{decisions.length === 1 ? '' : 's'} · {tasks.length} task{tasks.length === 1 ? '' : 's'}
            {items.filter(i => i.status === 'carried').length > 0 && <> · {items.filter(i => i.status === 'carried').length} carried to the next meeting</>}
          </div>
          {decisions.length > 0 && <>
            <span style={label}>Decisions</span>
            {decisions.map(x => <div key={x.id} style={{ fontSize: 13.5, lineHeight: 1.5, padding: '5px 0' }}><span style={{ color: 'var(--green, #6f9a7e)', fontWeight: 700 }}>✓ </span>{x.pid && <span style={{ fontFamily: MONO, color: 'var(--accent, #c8963e)' }}>{x.pid} · </span>}{x.body}</div>)}
          </>}
          <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
            <button type="button" style={btn('primary')} onClick={copyRecap}>{copied ? 'Copied ✓' : 'Copy recap for Slack / WhatsApp'}</button>
          </div>
        </>
      ) : (
        <>
          <div style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)' }}>{live ? 'IN THE ROOM' : 'BEFORE THE MEETING'}</div>
          <div style={{ fontSize: 14, marginTop: 8, lineHeight: 1.6, color: 'var(--text-dim, #9394a8)' }}>
            {items.length === 0
              ? 'Build the agenda on the left — start from what Pulse suggests, then add your own. Anyone invited can add items.'
              : live ? 'Pick an item on the left. For a property you get its stage, dates, spend and open work; write the notes and decisions, and turn each action into a task.'
                     : `${items.length} item${items.length === 1 ? '' : 's'} ready. Pick one to see its context, or start the meeting.`}
          </div>
          {tasks.filter(isActive).length > 0 && <div style={{ fontSize: 13, marginTop: 10 }}>{tasks.filter(isActive).length} task{tasks.filter(isActive).length === 1 ? '' : 's'} open from this meeting.</div>}
        </>
      )}
    </section>
  )

  return (
    <div style={{ minHeight: '100svh', background: 'var(--bg, #16171f)', color: 'var(--text, #e8e8f0)', fontFamily: SANS }}>
      <style>{CSS}</style>
      <AppHeader accent={live ? 'var(--green, #6f9a7e)' : undefined} />
      <main className="mr-wrap">
        <Link to="/meetings" style={{ color: 'var(--text-dim, #9394a8)', fontFamily: MONO, fontSize: 11.5, textDecoration: 'none' }}>‹ All meetings</Link>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', margin: '8px 0 14px' }}>
          <div style={{ flex: '1 1 300px', minWidth: 0 }}>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, lineHeight: 1.3, wordBreak: 'break-word' }}>{m.title}</h1>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 6, fontSize: 12.5, color: 'var(--text-dim, #9394a8)' }}>
              {live && <Pill tone="var(--green, #6f9a7e)" solid>LIVE · <Elapsed since={m.started_at} /></Pill>}
              {done && <Pill tone="var(--text-dim, #9394a8)">ENDED</Pill>}
              {cancelled && <Pill tone="var(--red, #b0645b)">CANCELLED</Pill>}
              <span>{whenText(m.starts_at)} · {m.duration_min} min · {kindLabel(m.kind)}</span>
              <span>· {m.attendees.map(nameOf).join(', ') || 'nobody invited'}</span>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {m.status === 'scheduled' && <button type="button" style={btn()} onClick={() => setEditing(true)}>Edit</button>}
            {(live || done) && <button type="button" style={btn()} onClick={copyRecap}>{copied ? 'Copied ✓' : 'Copy recap'}</button>}
            {m.status === 'scheduled' && <button type="button" style={btn('primary')} disabled={busy} onClick={() => run(supabase.from('meetings').update({ status: 'live' }).eq('id', id))}>Start meeting</button>}
            {live && <button type="button" style={btn('primary')} disabled={busy} onClick={() => { setSel(null); run(supabase.from('meetings').update({ status: 'done' }).eq('id', id)) }}>End meeting</button>}
            {done && <button type="button" style={btn('ghost')} disabled={busy} onClick={() => run(supabase.from('meetings').update({ status: 'live' }).eq('id', id))}>Reopen</button>}
          </div>
        </div>
        <ErrorNote>{err}</ErrorNote>

        {phone
          ? (item ? panel : <>{overview}<div style={{ height: 14 }} />{agenda}</>)
          : <div className="mr-grid">{agenda}<div style={{ position: 'sticky', top: 12 }}>{item ? panel : overview}</div></div>}
      </main>

      {editing && <MeetingForm mode="meeting" row={m} team={team} me={me} onClose={() => setEditing(false)}
        onSaved={(row) => { setEditing(false); if (!row) navigate('/meetings'); else reload() }} />}
      {taskDefaults && <TaskModal team={team} me={me} defaults={taskDefaults} onClose={() => setTaskDefaults(null)} onSaved={() => { setTaskDefaults(null); reload() }} />}
      {openTask && <TaskDetail key={openTask} id={openTask} team={team} nameOf={nameOf} onClose={() => setOpenTask(null)} onChanged={reload} />}
    </div>
  )
}
