// Vendor expenses — shared by the vendor's Claims tab (/attend) and the
// office's Expenses tab (Vendor management). Rules live in the database
// (vendor_expenses.sql); this is labels, colours and formatting only.

export const M = { red: '#b0645b', redSoft: 'rgba(176,100,91,0.16)', amber: '#a8895a', amberSoft: 'rgba(168,137,90,0.16)', green: '#6f9a7e', greenSoft: 'rgba(111,154,126,0.16)', blue: '#7f93b8', blueSoft: 'rgba(127,147,184,0.16)', grey: '#8b8da0', greySoft: 'rgba(107,109,130,0.16)' }

export const CATEGORY = {
  travel:    { label: 'Travel',    icon: '🚕', hint: 'Cab, auto, bus, fuel, parking' },
  materials: { label: 'Materials', icon: '🧱', hint: 'Bought for a job' },
  tools:     { label: 'Tools',     icon: '🛠', hint: 'Tools or their repair' },
  food:      { label: 'Food',      icon: '🍱', hint: 'Meals on a long day' },
  courier:   { label: 'Courier',   icon: '📦', hint: 'Delivery or porter' },
  other:     { label: 'Other',     icon: '•',  hint: 'Say what it was' },
}

export const METHOD = { upi: 'UPI', bank: 'Bank transfer', cash: 'Cash', other: 'Other' }

// One status reads differently for the two kinds of bill: a budget bill is
// only ever checked, a claim is checked and then paid.
export function statusOf(e) {
  const budget = e.source === 'budget'
  switch (e.status) {
    case 'submitted': return { key: 'submitted', label: 'To verify', vendor: 'With the office', ink: M.amber, soft: M.amberSoft }
    case 'approved':  return budget
      ? { key: 'approved', label: 'Verified', vendor: 'Accepted', ink: M.green, soft: M.greenSoft }
      : { key: 'approved', label: 'To pay', vendor: 'Approved · payment coming', ink: M.blue, soft: M.blueSoft }
    case 'paid':      return { key: 'paid', label: 'Paid', vendor: 'Paid', ink: M.green, soft: M.greenSoft }
    case 'rejected':  return { key: 'rejected', label: 'Rejected', vendor: 'Not accepted', ink: M.red, soft: M.redSoft }
    default:          return { key: 'cancelled', label: 'Cancelled', vendor: 'Cancelled', ink: M.grey, soft: M.greySoft }
  }
}

export const num = (n) => Number(n || 0)
export const rupee = (n) => {
  const v = num(n)
  return (v < 0 ? '−₹' : '₹') + Math.abs(Math.round(v)).toLocaleString('en-IN')
}

export function todayIST() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)
}
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export function dayLabel(day, withYear = false) {
  if (!day) return ''
  const d = new Date(`${String(day).slice(0, 10)}T00:00:00`)
  return d.toLocaleDateString('en-GB', withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' })
}
export function whenLabel(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  const mins = Math.round((Date.now() - d.getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`
  if (mins < 7 * 24 * 60) return `${Math.round(mins / 1440)} d ago`
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

// How full a budget is, for the bar: 0 = untouched, 1 = used up (or over).
export function budgetUse(b) {
  if (!b) return 0
  const lim = num(b.limit)
  if (lim <= 0) return 0
  return Math.max(0, Math.min(1, (lim - num(b.balance)) / lim))
}
export function budgetTone(b) {
  const bal = num(b?.balance), lim = num(b?.limit)
  if (bal <= 0) return 'out'
  if (bal <= lim * 0.2) return 'low'
  return 'ok'
}

export const expenseFolder = (id) => `expenses/${id}`
