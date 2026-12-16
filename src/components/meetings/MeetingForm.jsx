import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { MEETING_KINDS, WEEKDAYS, toLocalInput, fromLocalInput } from '../../utils/meetings'
import { input, label, btn } from './kit'
import { Modal, Chip, PeoplePicker, ErrorNote } from './ui'

const DURATIONS = [15, 30, 45, 60, 90]

// mode 'meeting' — a one-off meeting (new, or editing/rescheduling one occurrence)
// mode 'series'  — a weekly meeting; Pulse creates each week's occurrence itself
export default function MeetingForm({ mode, row, team, me, onClose, onSaved }) {
  const series = mode === 'series'
  const soon = () => { const d = new Date(Date.now() + 30 * 6e4); d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0); return d }
  const [f, setF] = useState(() => ({
    title: row?.title || '',
    kind: row?.kind || 'team',
    attendees: row?.attendees || (me ? [me] : []),
    duration_min: row?.duration_min || 45,
    starts: toLocalInput(row?.starts_at || soon()),
    weekday: row?.weekday ?? 1,
    start_time: (row?.start_time || '10:00').slice(0, 5),
    description: row?.description || '',
    active: row?.active ?? true,
  }))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const set = (k, v) => setF(s => ({ ...s, [k]: v }))
  const ok = f.title.trim().length >= 2 && f.attendees.length > 0 && (series ? !!f.start_time : !!f.starts)

  const save = async () => {
    if (!ok || busy) return
    setBusy(true); setErr(null)
    const base = { title: f.title.trim(), kind: f.kind, attendees: f.attendees, duration_min: f.duration_min }
    const payload = series
      ? { ...base, weekday: f.weekday, start_time: f.start_time, description: f.description.trim() || null, active: f.active }
      : { ...base, starts_at: fromLocalInput(f.starts) }
    const table = series ? 'meeting_series' : 'meetings'
    const q = row?.id ? supabase.from(table).update(payload).eq('id', row.id) : supabase.from(table).insert(payload)
    const { data, error } = await q.select().single()
    setBusy(false)
    if (error) { setErr(error.message); return }
    onSaved(data)
  }
  const remove = async () => {
    if (!row?.id || busy) return
    setBusy(true)
    const { error } = series
      ? await supabase.from('meeting_series').delete().eq('id', row.id)
      : await supabase.from('meetings').update({ status: 'cancelled' }).eq('id', row.id)
    setBusy(false)
    if (error) { setErr(error.message); return }
    onSaved(null)
  }

  const title = series ? (row?.id ? 'Edit weekly meeting' : 'New weekly meeting') : (row?.id ? 'Edit meeting' : 'New meeting')
  return (
    <Modal title={title} onClose={onClose}
      footer={<>
        {row?.id && <button type="button" style={{ ...btn('danger'), marginRight: 'auto' }} disabled={busy} onClick={remove}>{series ? 'Delete series' : 'Cancel meeting'}</button>}
        <button type="button" style={btn()} onClick={onClose}>Close</button>
        <button type="button" style={{ ...btn('primary'), opacity: ok && !busy ? 1 : 0.5 }} disabled={!ok || busy} onClick={save}>{busy ? 'Saving…' : row?.id ? 'Save' : series ? 'Create weekly meeting' : 'Create meeting'}</button>
      </>}>
      <label style={label} htmlFor="mf-title">Name</label>
      <input id="mf-title" autoFocus style={input} value={f.title} maxLength={120} placeholder={series ? 'e.g. Monday ops review' : 'e.g. Quick sync on PID 288'} onChange={e => set('title', e.target.value)} />

      <span style={label}>Type</span>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {MEETING_KINDS.map(k => <Chip key={k.key} on={f.kind === k.key} onClick={() => set('kind', k.key)}>{k.label}</Chip>)}
      </div>

      {series ? (
        <>
          <span style={label}>Every</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {[1, 2, 3, 4, 5, 6, 0].map(d => <Chip key={d} on={f.weekday === d} onClick={() => set('weekday', d)}>{WEEKDAYS[d].slice(0, 3)}</Chip>)}
          </div>
          <label style={label} htmlFor="mf-time">At (India time)</label>
          <input id="mf-time" type="time" style={{ ...input, maxWidth: 160 }} value={f.start_time} onChange={e => set('start_time', e.target.value)} />
        </>
      ) : (
        <>
          <label style={label} htmlFor="mf-when">When</label>
          <input id="mf-when" type="datetime-local" style={{ ...input, maxWidth: 260 }} value={f.starts} onChange={e => set('starts', e.target.value)} />
        </>
      )}

      <span style={label}>Length</span>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {DURATIONS.map(d => <Chip key={d} on={f.duration_min === d} onClick={() => set('duration_min', d)}>{d} min</Chip>)}
      </div>

      <span style={label}>Who's in ({f.attendees.length})</span>
      <PeoplePicker team={team} value={f.attendees} onChange={v => set('attendees', v)} />

      {series && (
        <>
          <label style={label} htmlFor="mf-desc">What it's for (optional)</label>
          <input id="mf-desc" style={input} value={f.description} maxLength={300} onChange={e => set('description', e.target.value)} />
          {row?.id && (
            <div style={{ marginTop: 14 }}>
              <Chip on={!f.active} tone="var(--red, #b0645b)" onClick={() => set('active', !f.active)}>{f.active ? 'Pause this series' : 'Paused — tap to resume'}</Chip>
            </div>
          )}
        </>
      )}
      <div style={{ fontSize: 12, color: 'var(--text-dim, #9394a8)', marginTop: 14, lineHeight: 1.5 }}>
        {series
          ? 'Pulse creates each week\'s meeting two weeks ahead, drafts its agenda, and reminds everyone that morning and 15 minutes before.'
          : 'Everyone invited is notified now, and again 15 minutes before it starts.'}
      </div>
      <ErrorNote>{err}</ErrorNote>
    </Modal>
  )
}
