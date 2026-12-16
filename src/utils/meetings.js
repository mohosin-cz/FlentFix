// Meetings — shared words, dates and the plain-text recap.
// Server side: supabase/migrations/meetings.sql.

export const MEETING_KINDS = [
  { key: 'team',            label: 'Team meeting' },
  { key: 'property_review', label: 'Property review' },
  { key: 'tickets',         label: 'Tickets' },
  { key: 'one_on_one',      label: '1:1' },
  { key: 'other',           label: 'Other' },
]
export const kindLabel = (k) => (MEETING_KINDS.find(x => x.key === k) || {}).label || 'Meeting'

export const TASK_KINDS = [
  { key: 'task',    label: 'Task' },
  { key: 'issue',   label: 'Issue' },
  { key: 'request', label: 'Request' },
]

export const PRIORITIES = [
  { key: 'low',    label: 'Low',    tone: 'var(--text-muted, #6b6d82)' },
  { key: 'normal', label: 'Normal', tone: 'var(--text-dim, #9394a8)' },
  { key: 'high',   label: 'High',   tone: 'var(--accent, #c8963e)' },
  { key: 'urgent', label: 'Urgent', tone: 'var(--red, #b0645b)' },
]
export const priorityOf = (k) => PRIORITIES.find(p => p.key === k) || PRIORITIES[1]
const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 }

export const STATUS = {
  open:        { label: 'Open',        tone: 'var(--text-dim, #9394a8)' },
  in_progress: { label: 'In progress', tone: 'var(--accent, #c8963e)' },
  blocked:     { label: 'Blocked',     tone: 'var(--red, #b0645b)' },
  done:        { label: 'Done',        tone: 'var(--green, #6f9a7e)' },
  cancelled:   { label: 'Cancelled',   tone: 'var(--text-muted, #6b6d82)' },
}
export const isActive = (t) => t.status === 'open' || t.status === 'in_progress' || t.status === 'blocked'
export const isOverdue = (t) => isActive(t) && t.due_at && new Date(t.due_at).getTime() < Date.now()

// still worth showing as upcoming: live, or not yet over (plus a grace period)
export const stillOn = (m, graceMs = 0) => m.status === 'live' || new Date(m.starts_at).getTime() + m.duration_min * 6e4 > Date.now() - graceMs

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export const SUGGESTION_GROUPS = {
  carryover: 'Not reached last time',
  blockers:  'Blocked',
  overdue:   'Overdue tasks',
  followups: 'Open from the last meeting',
  attention: 'Properties going wrong',
  setups:    'Setups in the next 7 days',
  new:       'New properties this week',
}

const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
export function dayDiff(iso) {
  return Math.round((dayStart(new Date(iso)) - dayStart(new Date())) / 864e5)
}
export const timeText = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
export function dayText(iso) {
  const d = dayDiff(iso)
  if (d === 0) return 'Today'
  if (d === 1) return 'Tomorrow'
  if (d === -1) return 'Yesterday'
  return new Date(iso).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
}
export const whenText = (iso) => (iso ? `${dayText(iso)} · ${timeText(iso)}` : '')

// "due in 3h" · "due tomorrow 5:00 pm" · "overdue 2d"
export function dueInfo(t) {
  if (!t.due_at) return null
  const ms = new Date(t.due_at).getTime() - Date.now()
  const done = t.status === 'done' || t.status === 'cancelled'
  if (done) return { text: `was due ${dayText(t.due_at).toLowerCase()}`, tone: 'var(--text-muted, #6b6d82)' }
  if (ms < 0) {
    const h = Math.floor(-ms / 36e5)
    return { text: h < 1 ? 'overdue' : h < 24 ? `overdue ${h}h` : `overdue ${Math.floor(h / 24)}d`, tone: 'var(--red, #b0645b)', overdue: true }
  }
  const h = ms / 36e5
  if (h < 1) return { text: `due in ${Math.max(1, Math.round(ms / 6e4))} min`, tone: 'var(--red, #b0645b)' }
  if (h < 6) return { text: `due in ${Math.round(h)}h`, tone: 'var(--accent, #c8963e)' }
  if (dayDiff(t.due_at) <= 1) return { text: `due ${dayText(t.due_at).toLowerCase()} ${timeText(t.due_at)}`, tone: 'var(--accent, #c8963e)' }
  return { text: `due ${dayText(t.due_at)}`, tone: 'var(--text-dim, #9394a8)' }
}

// TAT shortcuts. "End of day" is 7 pm; a preset already past rolls forward.
export const TAT_PRESETS = [
  { label: '2 hours',  at: () => new Date(Date.now() + 2 * 36e5) },
  { label: '4 hours',  at: () => new Date(Date.now() + 4 * 36e5) },
  { label: 'Today',    at: () => eod(new Date().getHours() >= 18 ? 1 : 0) },
  { label: 'Tomorrow', at: () => eod(1) },
  { label: '3 days',   at: () => eod(3) },
  { label: '1 week',   at: () => eod(7) },
]
function eod(plusDays) {
  const d = new Date()
  d.setDate(d.getDate() + plusDays)
  d.setHours(19, 0, 0, 0)
  return d
}

// <input type="datetime-local"> speaks local time without a zone
export function toLocalInput(v) {
  if (!v) return ''
  const d = new Date(v)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
export const fromLocalInput = (s) => (s ? new Date(s).toISOString() : null)

export function sortTasks(list, by = 'due') {
  const a = [...list]
  if (by === 'newest') return a.sort((x, y) => (x.created_at < y.created_at ? 1 : -1))
  if (by === 'priority') return a.sort((x, y) => PRIORITY_RANK[x.priority] - PRIORITY_RANK[y.priority] || cmpDue(x, y))
  return a.sort(cmpDue)
}
function cmpDue(x, y) {
  const ax = isActive(x) ? 0 : 1, ay = isActive(y) ? 0 : 1
  if (ax !== ay) return ax - ay
  if (!x.due_at && !y.due_at) return x.created_at < y.created_at ? 1 : -1
  if (!x.due_at) return 1
  if (!y.due_at) return -1
  return x.due_at < y.due_at ? -1 : 1
}

export const inr = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN')

// The recap as plain text — for Slack or WhatsApp, which eat markdown.
export function recapText({ meeting, items, decisions, tasks, nameOf }) {
  const L = []
  L.push(`${meeting.title} — ${dayText(meeting.starts_at)}, ${timeText(meeting.starts_at)}`)
  if (meeting.attendees?.length) L.push(`With: ${meeting.attendees.map(nameOf).join(', ')}`)
  const block = (title, rows) => { if (rows.length) { L.push(''); L.push(title.toUpperCase()); rows.forEach(r => L.push('• ' + r)) } }
  block('Decisions', decisions.map(d => `${d.pid ? d.pid + ' — ' : ''}${d.body}`))
  block('Tasks', tasks.map(t => `${t.title} — ${nameOf(t.assigned_to)}${t.due_at ? `, ${dueInfo({ ...t, status: 'open' })?.text || ''}` : ''}${t.pid ? ` (PID ${t.pid})` : ''}`))
  block('Discussed', items.filter(i => i.status === 'discussed').map(i => `${i.pid ? i.pid + ' — ' : ''}${i.title}${i.notes ? `: ${i.notes.trim().replace(/\s+/g, ' ')}` : ''}`))
  block('Carried to next time', items.filter(i => i.status === 'pending' || i.status === 'carried').map(i => `${i.pid ? i.pid + ' — ' : ''}${i.title}`))
  if (meeting.notes?.trim()) { L.push(''); L.push('NOTES'); L.push(meeting.notes.trim()) }
  return L.join('\n')
}
