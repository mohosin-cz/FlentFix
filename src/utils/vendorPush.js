// Vendor notifications from Pulse — presets, smart audiences, and the preview.
//
// The server (staff_push_send in vendor_push_admin.sql) fills the
// placeholders for real; renderFor() here mirrors it so the preview shows each
// vendor exactly what they will get, and which vendors would be skipped.

export const PLACEHOLDERS = [
  { key: '{first_name}', label: 'First name', hint: 'Nikhil' },
  { key: '{pid}',        label: 'PID',        hint: 'their current work order, else where they checked in today' },
  { key: '{property}',   label: 'Property',   hint: 'name of that PID' },
  { key: '{site_pid}',   label: 'Site today', hint: 'PID they checked in at today' },
  { key: '{wo_end}',     label: 'Due date',   hint: 'their work order end date' },
  { key: '{today}',      label: 'Today',      hint: 'today’s date' },
]

export const LINKS = [
  { key: 'home',    label: 'App home' },
  { key: 'wo',      label: 'Their work order' },
  { key: 'leave',   label: 'Leave tab' },
  { key: 'payroll', label: 'Payroll tab' },
]

// Each preset carries the audience it is usually meant for, so picking one
// also picks the people — which the sender can still change.
export const PRESETS = [
  // attendance
  { key: 'checkin', group: 'Attendance', label: 'Check-in reminder', audience: 'not_in',
    title: 'Good morning {first_name}', body: 'You haven’t checked in yet today. Please check in on the Flent app when you reach site.', link: 'home' },
  { key: 'at_site', group: 'Attendance', label: 'Are you at site?', audience: 'has_work',
    title: 'Are you at PID {pid}?', body: '{property} — please confirm you’re on site and check in with PID {pid}.', link: 'wo' },
  { key: 'checkout', group: 'Attendance', label: 'Check-out reminder', audience: 'on_clock',
    title: 'Don’t forget to check out', body: 'You’re still checked in at PID {site_pid}. Check out on the Flent app before you leave site.', link: 'home' },
  { key: 'wrong_site', group: 'Attendance', label: 'Checked in at wrong PID', audience: 'on_clock',
    title: 'Check your PID', body: 'You checked in at PID {site_pid}, but your work today is PID {pid}. Please call the office if this is wrong.', link: 'wo' },
  // work
  { key: 'due_today', group: 'Work', label: 'Work due today', audience: 'due_today',
    title: 'PID {pid} is due today', body: 'Please finish and mark items done on the work order for {property}.', link: 'wo' },
  { key: 'overdue', group: 'Work', label: 'Work overdue', audience: 'overdue',
    title: 'PID {pid} is overdue', body: 'The work order for {property} was due {wo_end}. Update the items or call the office.', link: 'wo' },
  { key: 'update_wo', group: 'Work', label: 'Update your work order', audience: 'has_work',
    title: 'Update PID {pid}', body: 'Tick off what’s finished on the work order so the office can verify it.', link: 'wo' },
  { key: 'material', group: 'Work', label: 'Material ready', audience: 'has_work',
    title: 'Material ready for PID {pid}', body: 'Material for {property} is ready. Collect it from the office before going to site.', link: 'wo' },
  // office
  { key: 'call', group: 'Office', label: 'Call the office', audience: 'pick',
    title: 'Please call the office', body: '{first_name}, the office is trying to reach you. Please call back when you can.', link: 'home' },
  { key: 'meeting', group: 'Office', label: 'Team meeting', audience: 'all',
    title: 'Team meeting', body: 'Team meeting at the office tomorrow at 10 AM. Please be on time.', link: 'home' },
  { key: 'holiday', group: 'Office', label: 'Holiday notice', audience: 'all',
    title: 'Holiday notice', body: 'The office is closed on <date>. No site work that day.', link: 'home' },
  { key: 'salary', group: 'Office', label: 'Salary credited', audience: 'all',
    title: 'Salary credited', body: 'This month’s salary has been credited to your bank account. Details are in your Payroll tab.', link: 'payroll' },
  { key: 'safety', group: 'Office', label: 'Safety reminder', audience: 'all',
    title: 'Safety first', body: 'Wear shoes and gloves on site, and switch off the mains before any electrical work.', link: 'home' },
  { key: 'custom', group: 'Custom', label: 'Write your own', audience: null, title: '', body: '', link: 'home' },
]

// Smart audiences: each is a rule over staff_push_audience() rows.
export const AUDIENCES = [
  { key: 'all',       label: 'Everyone',            test: () => true },
  { key: 'on',        label: 'Notifications on',    test: v => v.devices > 0 },
  { key: 'not_in',    label: 'Not checked in today', test: v => !v.checked_in_at && !v.on_leave },
  { key: 'on_clock',  label: 'On site now',         test: v => v.on_clock },
  { key: 'has_work',  label: 'Has open work',       test: v => !!v.wo_pid },
  { key: 'due_today', label: 'Due today',           test: v => v.wo_due_today },
  { key: 'overdue',   label: 'Overdue',             test: v => v.wo_overdue },
  { key: 'on_leave',  label: 'On leave today',      test: v => v.on_leave },
  { key: 'pick',      label: 'Pick by hand',        test: () => false },
]

const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || ''
const todayLabel = () => new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })
const dLabel = (d) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '')

export const usesPid = (s) => /\{(pid|property)\}/.test(s)
export const usesSite = (s) => /\{site_pid\}/.test(s)

// → { title, body, skip }  skip is the reason this vendor would not get it.
export function renderFor(v, title, body) {
  const all = `${title}${body}`
  const pid = v.wo_pid || v.site_pid || ''
  if (usesPid(all) && !pid) return { skip: 'no work order or site today' }
  if (usesSite(all) && !v.site_pid) return { skip: 'not checked in at a PID today' }
  const prop = v.wo_property || (pid ? `PID ${pid}` : '')
  const fill = (s) => s
    .replaceAll('{first_name}', firstName(v.full_name))
    .replaceAll('{name}', v.full_name || '')
    .replaceAll('{pid}', pid)
    .replaceAll('{property}', prop)
    .replaceAll('{site_pid}', v.site_pid || '')
    .replaceAll('{wo_end}', dLabel(v.wo_end))
    .replaceAll('{today}', todayLabel())
  return { title: fill(title), body: fill(body), skip: null }
}

// What a row in the log is, in words a person uses.
export function outboxState(r) {
  if (r.cancelled_at) return 'cancelled'
  if (r.result === 'no device') return 'no_phone'
  if (r.result === 'device gone') return 'phone_gone'
  if (r.sent_at && String(r.result || '').startsWith('sent')) return 'delivered'
  if (!r.sent_at && new Date(r.send_at) > new Date()) return 'scheduled'
  if (!r.sent_at && r.attempts >= 5) return 'failed'
  if (!r.sent_at && r.attempts > 0 && r.result && r.result !== 'retrying') return 'retrying'
  if (!r.sent_at) return 'sending'
  return 'delivered'
}

export const KIND_LABEL = {
  wo_assigned: 'Work order assigned',
  wo_sent_back: 'Item sent back',
  leave_decided: 'Leave decided',
  payslip_ready: 'Payslip ready',
  expense_decided: 'Expense claim decided',
  expense_paid: 'Reimbursement paid',
  budget_topup: 'Budget given or topped up',
  test: 'Test',
  custom: 'Custom',
}

// Indian mobile → wa.me number. Ten digits get the 91; anything else is left as typed.
export function waNumber(phone) {
  const d = String(phone || '').replace(/\D/g, '')
  if (d.length === 10) return `91${d}`
  if (d.length === 12 && d.startsWith('91')) return d
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`
  return d || null
}

export const INVITE_TEXT = (name) =>
  `Hi ${firstName(name)}, please turn on notifications in the Flent app so you get new work orders, leave decisions and payslips straight away.\n\n` +
  `1. Open the Flent app (iPhone: open it from your home screen, not Safari)\n` +
  `2. Tap "Turn on" in the "Get notified" card — or Profile → Notifications\n` +
  `3. Tap Allow\n\nYou'll get a test notification straight away.`
