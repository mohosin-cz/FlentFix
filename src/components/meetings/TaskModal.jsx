import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { TASK_KINDS, PRIORITIES, TAT_PRESETS, toLocalInput, fromLocalInput, whenText } from '../../utils/meetings'
import { input, label, btn } from './kit'
import { Modal, Chip, ErrorNote } from './ui'

// New task / issue / request to a Pulse user, with a TAT.
// `defaults` pre-fills it from where it was opened (a meeting, an agenda item, a PID).
export default function TaskModal({ team, me, defaults = {}, onClose, onSaved }) {
  const [f, setF] = useState({
    kind: defaults.kind || 'task',
    title: defaults.title || '',
    detail: defaults.detail || '',
    assigned_to: defaults.assigned_to || me || '',
    pid: defaults.pid || '',
    priority: defaults.priority || 'normal',
    due: '',
  })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const set = (k, v) => setF(s => ({ ...s, [k]: v }))
  const ok = f.title.trim().length >= 2 && f.assigned_to

  const save = async () => {
    if (!ok || busy) return
    setBusy(true); setErr(null)
    const { data, error } = await supabase.from('team_tasks').insert({
      kind: f.kind, title: f.title.trim(), detail: f.detail.trim() || null, assigned_to: f.assigned_to, requested_by: me,
      pid: f.pid.trim() || null, priority: f.priority, due_at: fromLocalInput(f.due),
      meeting_id: defaults.meeting_id || null, agenda_item_id: defaults.agenda_item_id || null,
    }).select().single()
    setBusy(false)
    if (error) { setErr(error.message); return }
    onSaved(data)
  }

  return (
    <Modal title={`New ${f.kind}`} onClose={onClose}
      footer={<>
        <button type="button" style={btn()} onClick={onClose}>Cancel</button>
        <button type="button" style={{ ...btn('primary'), opacity: ok && !busy ? 1 : 0.5 }} disabled={!ok || busy} onClick={save}>{busy ? 'Saving…' : `Create ${f.kind}`}</button>
      </>}>
      <div style={{ display: 'flex', gap: 6, marginTop: 14 }}>
        {TASK_KINDS.map(k => <Chip key={k.key} on={f.kind === k.key} onClick={() => set('kind', k.key)}>{k.label}</Chip>)}
      </div>

      <label style={label} htmlFor="tk-title">What needs doing</label>
      <input id="tk-title" autoFocus style={input} value={f.title} maxLength={200} placeholder="e.g. Confirm the carpenter for the wardrobe fix"
        onChange={e => set('title', e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save() }} />

      <label style={label} htmlFor="tk-detail">Details (optional)</label>
      <textarea id="tk-detail" style={{ ...input, minHeight: 70, resize: 'vertical' }} value={f.detail} onChange={e => set('detail', e.target.value)} />

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 200px' }}>
          <label style={label} htmlFor="tk-who">Who does it</label>
          <select id="tk-who" style={input} value={f.assigned_to} onChange={e => set('assigned_to', e.target.value)}>
            <option value="">Pick a person</option>
            {team.map(p => <option key={p.email} value={p.email}>{p.name}{p.email === me ? ' (me)' : ''}</option>)}
          </select>
        </div>
        <div style={{ flex: '0 1 140px' }}>
          <label style={label} htmlFor="tk-pid">PID (optional)</label>
          <input id="tk-pid" style={{ ...input, fontFamily: 'var(--font-mono, monospace)' }} value={f.pid} maxLength={20} placeholder="288" onChange={e => set('pid', e.target.value)} />
        </div>
      </div>

      <span style={label}>Priority</span>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {PRIORITIES.map(p => <Chip key={p.key} on={f.priority === p.key} tone={p.tone} onClick={() => set('priority', p.key)}>{p.label}</Chip>)}
      </div>

      <span style={label}>Needed by (TAT)</span>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
        {TAT_PRESETS.map(p => <Chip key={p.label} on={false} onClick={() => set('due', toLocalInput(p.at()))}>{p.label}</Chip>)}
        {f.due && <button type="button" style={btn('ghost', true)} onClick={() => set('due', '')}>No deadline</button>}
      </div>
      <input type="datetime-local" aria-label="Needed by" style={{ ...input, maxWidth: 260 }} value={f.due} onChange={e => set('due', e.target.value)} />
      <div style={{ fontSize: 12, color: 'var(--text-dim, #9394a8)', marginTop: 6 }}>
        {f.due ? `Due ${whenText(fromLocalInput(f.due))}. They get a reminder 2 hours before, and you both hear if it goes overdue.` : 'No deadline — it will not be chased.'}
      </div>
      <ErrorNote>{err}</ErrorNote>
    </Modal>
  )
}
