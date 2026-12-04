// The billboard's rules, in one place, so the board and the list can never
// disagree about whether a property is live, about to set up, or in trouble.
// Every function takes a row from properties_billboard() and `now` (ms).
//
// Setup runs 9:00–18:00 IST on the setup date (rule from the user,
// 4 Dec 2026). Anything during that window is the live setup.

export const HOUR = 3600e3
export const DAY = 24 * HOUR
const IST = 5.5 * HOUR

export const dayStart = (iso) => new Date(`${iso}T00:00:00+05:30`).getTime()
export const isoOf = (t) => new Date(t + IST).toISOString().slice(0, 10)
export const setupFrom = (r) => (r.setup ? dayStart(r.setup) + 9 * HOUR : null)
export const setupTo = (r) => (r.setup ? dayStart(r.setup) + 18 * HOUR : null)

export const isOpen = (r) => r.code !== 'closed'
export const isLive = (r, now) => { const f = setupFrom(r); return isOpen(r) && f != null && now >= f && now < setupTo(r) }
export const isSoon = (r, now) => { const f = setupFrom(r); return isOpen(r) && f != null && f > now && f - now <= DAY }
// a saved inspection that is not finished yet — the journey's own step
export const isInspecting = (r) => r.code === 'inspection_in_progress'
export const dayDone = (r, now) => isOpen(r) && !!r.setup && r.setup === isoOf(now) && now >= setupTo(r)

// the six phases of the journey bar (JourneyPhases.jsx)
export const PHASES = [
  { key: 'Inspect', from: 1, to: 4 },
  { key: 'Estimate', from: 5, to: 8 },
  { key: 'Plan', from: 9, to: 12 },
  { key: 'Setup', from: 13, to: 17 },
  { key: 'Close-out', from: 18, to: 21 },
  { key: 'Finish', from: 22, to: 24 },
]
export const phaseOf = (r) => PHASES.findIndex(p => r.no >= p.from && r.no <= p.to)

export function inr(n) {
  if (n == null) return '—'
  const v = Number(n)
  if (v >= 1e5) return `₹${(v / 1e5).toFixed(2).replace(/\.?0+$/, '')}L`
  if (v >= 1e3) return `₹${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1).replace(/\.0$/, '')}k`
  return `₹${Math.round(v)}`
}
export function until(ms) {
  const h = ms / HOUR
  if (h < 1) return `in ${Math.max(1, Math.round(ms / 60e3))}m`
  if (h < 24) return `in ${Math.round(h)}h`
  return `in ${Math.round(h / 24)}d`
}
export const fmtDay = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
export const weekday = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short' })

// Five plain checks before a setup can start.
export function readiness(r) {
  return [
    { key: 'Estimate final', ok: !!r.final },
    { key: 'Work orders raised', ok: r.wos > 0 },
    { key: 'Vendors assigned', ok: r.wos > 0 && r.wo_novendor === 0 },
    { key: 'Work-order dates set', ok: r.wos > 0 && r.wo_nodate === 0 },
    { key: 'WiFi / RO / pest booked', ok: !!(r.wifi && r.ro && r.pest) },
  ]
}

// Every problem a property has, most serious first. tone: r = red, a = amber, m = muted.
export function flagsOf(r, now) {
  if (!isOpen(r)) return []
  const out = []
  const f = setupFrom(r)
  const missing = readiness(r).filter(c => !c.ok)
  if (f != null && f > now && f - now <= 2 * DAY && missing.length) {
    out.push({ w: 100, tone: 'r', label: 'NOT READY', why: `Setup ${until(f - now)}. Missing: ${missing.map(c => c.key.toLowerCase()).join(', ')}` })
  }
  const approved = Number(r.approved || 0), spent = Number(r.spent || 0)
  if (approved > 0 && spent > approved) {
    out.push({ w: 70, tone: 'r', label: `OVER BUDGET +${Math.round((spent / approved - 1) * 100)}%`, why: `${inr(spent)} spent against ${inr(approved)} approved` })
  }
  if (spent > 0 && !r.final) {
    out.push({ w: 60, tone: 'r', label: 'SPENT BEFORE FINAL', why: `${inr(spent)} paid out while the estimate is not final` })
  }
  if (f != null && now > setupTo(r) && r.no > 0 && r.no < 13) {
    out.push({ w: 45, tone: 'a', label: 'SETUP DATE PASSED', why: `Setup was ${fmtDay(r.setup)}; still at “${r.stage}”` })
  }
  if (r.disputed > 0) out.push({ w: 40, tone: 'a', label: `${r.disputed} DISPUTED`, why: 'Items sent back to the vendor' })
  if (r.urg === 'overdue') out.push({ w: 10 + Math.min(r.over || 0, 60), tone: 'm', label: r.over != null ? `${r.over}D LATE` : 'LATE', why: r.stage })
  return out.sort((a, b) => b.w - a.w)
}
export const flagScore = (flags) => flags.reduce((n, x) => n + x.w, 0)

// One state per property for the list, in pin order.
export function liveState(r, now) {
  if (!r) return 'normal'
  if (isLive(r, now)) return 'live'
  if (isInspecting(r)) return 'insp'
  if (isSoon(r, now)) return 'soon'
  return 'normal'
}
export const PIN_RANK = { live: 0, insp: 1, soon: 2, normal: 3 }

// The setup board: live now, starting within 24h, then the next 7 days.
export function boardRows(rows, now) {
  const out = []
  for (const r of rows) {
    if (!isOpen(r) || !r.setup) continue
    const f = setupFrom(r)
    const notReady = flagsOf(r, now).find(x => x.label === 'NOT READY')
    if (isLive(r, now)) {
      out.push({ r, rank: 0, t: f, when: 'ON SITE', kind: 'live', day: (now - f) / (setupTo(r) - f) })
    } else if (f > now && f - now <= 7 * DAY) {
      const soon = f - now <= DAY
      out.push({
        r, rank: soon ? 1 : 2, t: f,
        when: soon ? until(f - now) : `${weekday(r.setup)} ${new Date(`${r.setup}T12:00:00`).getDate()}`,
        kind: notReady ? 'risk' : soon ? 'board' : 'sched', why: notReady?.why,
      })
    } else if (dayDone(r, now)) {
      out.push({ r, rank: 3, t: f, when: 'TODAY', kind: 'done' })
    }
  }
  return out.sort((a, b) => a.rank - b.rank || a.t - b.t)
}
