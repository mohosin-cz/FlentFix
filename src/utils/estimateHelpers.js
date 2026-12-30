// Pure helpers shared by the estimate workbench and the pieces split out of it.
// Extracted so a component in components/estimate can use them without importing
// from a 2,000-line page module.

// Older inspections wrote 'as_actuals' / 'no_cost'; the database now
// normalises them (cost_type_canonical.sql), but sent snapshots still carry
// them, so every reader goes through costKind.
export function costKind(ct) { return ct === 'actuals' || ct === 'as_actuals' ? 'actuals' : ct === 'nil' || ct === 'no_cost' ? 'nil' : 'priced' }
// Priced and on-actuals lines both carry a figure and both count in the total;
// an actuals figure is an assumed cost, settled after the work.
export function isCosted(it) { return costKind(it.cost_type) !== 'nil' }
export function isActuals(it) { return costKind(it.cost_type) === 'actuals' }

export function uiType(ct) { const k = costKind(ct); return k === 'actuals' ? 'actual' : k === 'nil' ? 'none' : 'priced' }
export function dbType(t)  { return t === 'actual' ? 'actuals' : t === 'none' ? 'nil' : 'priced' }

export const TRADE_COL = {
  woodwork:'var(--amber)',carpentry:'var(--amber)',
  electrical:'var(--blue)',plumbing:'var(--teal)',
  cleaning:'var(--good)',painting:'#a78bfa',
  civil:'var(--clay)',waterproofing:'var(--blue)',
  flooring:'var(--amber)',hvac:'var(--teal)',masonry:'var(--clay)',
}
export function tc(t) { return TRADE_COL[(t||'').toLowerCase()] || 'var(--muted)' }

export function rrTxt(s) { return s <= 3 ? 'replace' : s <= 6 ? 'repair' : 'ok' }
export function scls(s)  { return s <= 3 ? 'lo' : s <= 6 ? 'mid' : 'hi' }
export function barCol(s){ return s <= 3 ? 'var(--clay)' : s <= 6 ? 'var(--amber)' : 'var(--good)' }

export function fmt(n) { return (n || 0).toLocaleString('en-IN') }

export function itemTot(it) {
  // total_cost wins when present — it is the generated column and already
  // accounts for qty. Recomputing would silently disagree with the database.
  if (it.total_cost != null) return it.total_cost
  return ((it.material_cost || 0) + (it.labour_cost || 0)) * (it.qty || 1)
}

export function getScore(it)  { return it.inspection_line_items?.item_score ?? null }
export function getNotes(it)  { return it.inspection_line_items?.notes ?? '' }
export function getAvail(it)  { return it.inspection_line_items?.availability_status ?? '' }

// Where a line's photos and videos live. A line from the inspection shares the
// finding's media (line_item_id); a line added on the workbench has no finding,
// so its media is filed under the estimate line itself.
export function mediaKey(it) { return it.line_item_id || it.id }

export function maxSort(items) { return items.length ? Math.max(...items.map(i => i.sort_order || 0)) : 0 }

// "3d", "5h", "just now" — a duration you can read at a glance rather than a
// date you have to subtract in your head.
export function ago(iso) {
  if (!iso) return null
  const ms = Date.now() - new Date(iso).getTime()
  if (ms < 0) return 'just now'
  const mins = Math.floor(ms / 60000)
  if (mins < 60) return mins < 1 ? 'just now' : `${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h`
  const days = Math.floor(hrs / 24)
  return days < 31 ? `${days}d` : `${Math.floor(days / 30)}mo`
}

// A priced or on-actuals row that nobody has put a number against yet.
export function needsPricing(it) {
  return isCosted(it)
    && !['removed', 'excluded'].includes(it.status)
    && (it.material_cost || 0) + (it.labour_cost || 0) === 0
}

// What a rate-card row costs us: an explicit Flent price wins, then market,
// then the inclusive price marked up.
export function invPrice(r) {
  if (r.flent_price) return r.flent_price
  if (r.market_price) return r.market_price
  return Math.round((parseFloat(r.price_inc) || 0) * (1 + (r.margin_percent || 0) / 100))
}

// What the landlord's estimate shows: every line except the ones staff removed
// or excluded in the workbench. A no-price line is shown too, as "No charge",
// with nothing to approve and nothing added to the total.
//
// Until 30 Dec 2026 no-price lines were hidden. An estimate made final before
// that was approved without them and is frozen, so it stays as it was approved.
const NIL_SHOWN_FROM = new Date('2026-12-30T00:00:00+05:30')
export function hidesNil(est) { return !!est?.locked && !!est.locked_at && new Date(est.locked_at) < NIL_SHOWN_FROM }
export function onLandlordEstimate(it, est) {
  return it.status !== 'removed' && it.status !== 'excluded' && !(hidesNil(est) && costKind(it.cost_type) === 'nil')
}

// The number each line carries on the landlord's estimate (01, 02, …), so the
// workbench and the landlord can both say "item 07" and mean the same line.
// Same rules as LandlordEstimate: only lines the landlord sees, grouped by the
// room they were captured in — rooms in walk order (their lowest sort_order),
// "Whole Home" last — numbered top to bottom.
export function landlordNumbers(items, est) {
  const seen = (items || [])
    .filter(i => onLandlordEstimate(i, est))
    .sort((a, b) => (a.sort_order ?? 9999) - (b.sort_order ?? 9999))
  const rooms = new Map()
  for (const it of seen) {
    const k = it.section_name || ''
    if (!rooms.has(k)) rooms.set(k, { min: it.sort_order ?? 9999, items: [] })
    rooms.get(k).items.push(it)
  }
  const order = [...rooms.entries()].sort(([ka, a], [kb, b]) => (ka === '') - (kb === '') || a.min - b.min)
  const out = new Map()
  let n = 0
  for (const [, r] of order) for (const it of r.items) out.set(it.id, String(++n).padStart(2, '0'))
  return out
}

// Which of the ticked lines a bulk decision would change. Lines that already
// carry the decision are left alone, so approving a mix doesn't restamp who
// approved the others and when. Undo ('pending') only applies to approved and
// rejected lines, as it does in the drawer.
export function bulkTargets(lines, decision) {
  const st = (i) => i.status || 'pending'
  if (decision === 'pending') return lines.filter(i => ['approved', 'rejected'].includes(st(i)))
  return lines.filter(i => st(i) !== decision)
}

// What the landlord was sent, as opposed to estimates.total, which drops
// rejected lines as decisions come in. sent_total is stamped by the database
// on every send; without it (a read that didn't select it) every live costed
// line counts, rejected ones included, because they were on what went out.
export function sentAmount(estimate, items) {
  if (estimate?.sent_total != null) return Number(estimate.sent_total) || 0
  return (items || [])
    .filter(i => !['removed', 'excluded'].includes(i.status) && isCosted(i))
    .reduce((s, i) => s + ((parseFloat(i.material_cost) || 0) + (parseFloat(i.labour_cost) || 0)) * (Number(i.qty) || 1), 0)
}
