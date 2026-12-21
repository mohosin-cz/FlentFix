import { useState, useEffect, useMemo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { STEPS, stepName, firstName } from '../../utils/teamLoad'
import NewProperties from './NewProperties'

// Home's Setup ops board — the dashboard a setup ops associate opens on
// (profiles.job = 'setup_ops'; admins get it as a tab too). It is team-wide,
// not "my properties": everything across Pulse that is waiting on setup ops,
// grouped by where it is in the journey, plus what is on site and what is
// coming in the next two weeks.
//
// Reads: the journey rows Home already loads (passed in, so the counts match
// the rest of Home) and setup_calendar() for the next 14 days.

const MONO = "var(--font-nav, 'Urbanist', 'Poppins', sans-serif)"
const C = {
  panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', bg: 'var(--bg, #16171f)', border: 'var(--border, #2e3040)',
  text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)',
  accent: 'var(--accent, #c8963e)', green: 'var(--green, #6f9a7e)', red: 'var(--red, #b0645b)',
}
const SOFT = { red: 'rgba(176,100,91,0.14)', amber: 'rgba(200,150,62,0.14)', green: 'rgba(111,154,126,0.14)', grey: 'rgba(147,148,168,0.12)' }

const CSS = `
.so{display:grid;gap:14px;padding:16px 20px 20px}
.so-strip{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px}
.so-grid{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(0,1fr);gap:14px;align-items:start}
.so-col{display:grid;gap:14px;min-width:0}
.so-tabs{display:flex;gap:6px;flex-wrap:wrap;padding:10px 14px;border-bottom:1px solid var(--border,#2e3040)}
.so-tab{min-height:30px;padding:0 10px;border-radius:999px;border:1px solid var(--border,#2e3040);background:transparent;color:var(--text-dim,#9394a8);font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
.so-tab[aria-pressed=true]{border-color:rgba(200,150,62,0.5);background:rgba(200,150,62,0.12);color:var(--accent,#c8963e)}
.so-rows>*+*{border-top:1px solid var(--border,#2e3040)}
.so-row{display:grid;grid-template-columns:52px minmax(0,1fr) auto;gap:4px 12px;align-items:center;padding:10px 14px}
.so-btn{min-height:32px;padding:0 11px;border-radius:8px;border:1px solid rgba(200,150,62,0.45);background:rgba(200,150,62,0.12);color:var(--accent,#c8963e);font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
.so-link{font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-size:12px;font-weight:700;color:var(--accent,#c8963e);text-decoration:none;white-space:nowrap}
.so-link:hover{text-decoration:underline}
.so-q{height:32px;min-width:0;width:170px;padding:0 10px;border-radius:8px;border:1px solid var(--border,#2e3040);background:var(--bg-input,#252731);color:var(--text,#e8e8f0);font-size:12.5px;font-family:inherit;outline:none}
.so-q:focus{border-color:var(--accent,#c8963e)}
@media (max-width:1100px){.so-grid{grid-template-columns:minmax(0,1fr)}}
@media (max-width:720px){
  .so{padding:12px 12px 16px}
  .so-strip{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:minmax(128px,1fr);overflow-x:auto;padding-bottom:4px}
  .so-row{grid-template-columns:44px minmax(0,1fr)}
  .so-row>.so-act{grid-column:2;justify-self:start}
  .so-btn{min-height:40px}
  .so-q{width:100%;height:40px;font-size:16px}
  .so-pa:has(.so-q){flex-basis:100%;margin-left:0!important}
}`

const URG = { overdue: 0, today: 1, soon: 2, waiting: 3, done: 4 }
const PHASES = ['Explore', 'Inspect', 'Estimate', 'Plan', 'Setup', 'Close']
const STEP = Object.fromEntries(STEPS.map(s => [s.code, s]))
const ORDER = Object.fromEntries(STEPS.map((s, i) => [s.code, i]))
const LIVE = new Set(['setup_day', 'vendors_on_site', 'setup_in_progress', 'wo_overdue', 'disputed'])
const istDay = (offset = 0) => new Date(Date.now() + offset * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const dayLbl = (d) => new Date(d + 'T00:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const KIND = {
  setup: ['Setup', C.accent], stage_setup: ['Setup (Stage)', C.accent], revamp: ['Revamp', C.accent],
  handover: ['Handover', C.green], move_in: ['Move-in', C.dim], visit: ['Explore visit', C.dim],
}

const headline = (r) => (r.open_threads && r.open_threads[0]) || { code: r.stage_code, label: r.stage_label, blocked_on: r.blocked_on, age_days: r.age_days, next_action_label: r.next_action_label, next_action_route: r.next_action_route, urgency: r.urgency }
const waitsOnOps = (t) => (t.waiting_on || t.blocked_on || STEP[t.code]?.wait) === 'setup_ops'
const threadsOf = (r) => (r.open_threads && r.open_threads.length ? r.open_threads : [headline(r)])

function Panel({ title, meta, action, children }) {
  return (
    <section style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', borderBottom: `1px solid ${C.border}`, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontFamily: MONO, fontSize: 13.5, color: C.text, fontWeight: 600 }}>{title}</h2>
        {meta && <span style={{ fontFamily: MONO, fontSize: 11, color: C.muted }}>{meta}</span>}
        {action && <span className="so-pa" style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>{action}</span>}
      </div>
      {children}
    </section>
  )
}
const Empty = ({ children }) => <div style={{ padding: '14px', fontSize: 12.5, color: C.muted }}>{children}</div>
function Pill({ urgency, t }) {
  const [label, fg, bg] = urgency === 'overdue' ? [t.overdue_by ? `${t.overdue_by}d overdue` : 'Overdue', C.red, SOFT.red]
    : urgency === 'today' ? ['Today', C.accent, SOFT.amber]
    : urgency === 'soon' ? ['Soon', C.accent, SOFT.amber]
    : [t.age_days != null ? `${t.age_days}d waiting` : 'Waiting', C.dim, SOFT.grey]
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '1px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: fg, background: bg, whiteSpace: 'nowrap' }}>
    <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 999, background: fg }} />{label}
  </span>
}
function PidCell({ r }) {
  if (r.is_prospect) return <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, color: C.dim }}>Explore</span>
  return <Link to={`/properties/${r.pid}`} className="so-link" style={{ fontSize: 12.5 }}>{r.pid}</Link>
}

export default function SetupOpsDesk({ home, me }) {
  const navigate = useNavigate()
  const [phase, setPhase] = useState('all')
  const [urg, setUrg] = useState('all')
  const [mineOnly, setMineOnly] = useState(false)
  const [q, setQ] = useState('')
  const [cal, setCal] = useState({ loading: true, error: null, events: [], vendors: [] })

  useEffect(() => {
    let off = false
    supabase.rpc('setup_calendar', { p_from: istDay(0), p_to: istDay(13) }).then(({ data, error }) => {
      if (!off) setCal({ loading: false, error: error ? error.message : null, events: data?.events || [], vendors: data?.vendors || [] })
    })
    return () => { off = true }
  }, [])

  const live = useMemo(() => (home.rows || []).filter(r => !['closed', 'archived', 'explore_not_taken'].includes(r.stage_code)), [home.rows])

  // one line per thing waiting on setup ops (a property can have several)
  const work = useMemo(() => live.flatMap(r => threadsOf(r)
    .filter(t => t.urgency !== 'done' && waitsOnOps(t))
    .map(t => ({ r, t, phase: STEP[t.code]?.phase || (r.is_prospect ? 'Explore' : 'Plan') })))
    .sort((a, b) => ((URG[a.t.urgency] ?? 9) - (URG[b.t.urgency] ?? 9))
      || ((a.r.days_to_setup ?? 9999) - (b.r.days_to_setup ?? 9999))
      || ((ORDER[a.t.code] ?? 99) - (ORDER[b.t.code] ?? 99))
      || ((b.t.age_days ?? 0) - (a.t.age_days ?? 0))), [live])

  const onSite = useMemo(() => live.flatMap(r => { const t = threadsOf(r).find(x => LIVE.has(x.code) && x.urgency !== 'done'); return t ? [{ r, t }] : [] })
    .sort((a, b) => (ORDER[a.t.code] ?? 99) - (ORDER[b.t.code] ?? 99)), [live])

  const today = istDay(0)
  const mine = (x) => (x.r.owner_email || '').toLowerCase() === me
  const needle = q.trim().toLowerCase()
  const shown = work.filter(x =>
    (phase === 'all' || x.phase === phase) &&
    (urg === 'all' || x.t.urgency === urg) &&
    (!mineOnly || mine(x)) &&
    (!needle || `${x.r.pid} ${x.r.property_name || ''} ${stepName(x.t.code, x.t.label)}`.toLowerCase().includes(needle)))
  const count = (p) => work.filter(x => p === 'all' || x.phase === p).length

  const setups7 = cal.events.filter(e => ['setup', 'stage_setup', 'revamp'].includes(e.kind) && e.date <= istDay(6) && !e.x?.closed)
  const vendorsToday = cal.vendors.filter(v => v.day === today)
  const verify = work.filter(x => x.t.code === 'items_to_verify')
  const stats = [
    { k: 'Overdue', v: work.filter(x => x.t.urgency === 'overdue').length, tone: C.red, h: 'past their limit', go: () => { setUrg('overdue'); setPhase('all') } },
    { k: 'Due today', v: work.filter(x => x.t.urgency === 'today').length, tone: C.accent, h: 'waiting on setup ops', go: () => { setUrg('today'); setPhase('all') } },
    { k: 'Setups · 7 days', v: setups7.length, tone: C.text, h: setups7.slice(0, 3).map(e => `${e.pid} ${dayLbl(e.date).split(',')[0]}`).join(' · ') || 'none planned', go: () => document.getElementById('so-next')?.scrollIntoView({ behavior: 'smooth' }) },
    { k: 'Vendors on site', v: vendorsToday.length, tone: C.text, h: vendorsToday.length ? `today · ${new Set(vendorsToday.flatMap(v => v.pids || [])).size} propert${new Set(vendorsToday.flatMap(v => v.pids || [])).size === 1 ? 'y' : 'ies'}` : 'nobody booked today', go: () => document.getElementById('so-site')?.scrollIntoView({ behavior: 'smooth' }) },
    { k: 'To verify', v: verify.length, tone: C.green, h: verify.length ? 'vendor work to check' : 'all clear', go: () => { setPhase('Setup'); setUrg('all'); setQ('verify') } },
  ]

  // next 14 days, by day
  const days = useMemo(() => {
    const m = new Map()
    for (const e of cal.events) { if (!m.has(e.date)) m.set(e.date, []); m.get(e.date).push(e) }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [cal.events])
  const vendorCount = (d) => cal.vendors.filter(v => v.day === d).length

  if (home.error) return <div className="so"><style>{CSS}</style><Empty>Couldn’t load the journey — {home.error}</Empty></div>

  return (
    <div className="so">
      <style>{CSS}</style>

      <div className="so-strip">
        {stats.map(s => (
          <button key={s.k} type="button" onClick={s.go}
            style={{ textAlign: 'left', background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, padding: '11px 13px', display: 'grid', gap: 4, cursor: 'pointer', color: C.text, minWidth: 0 }}>
            <span style={{ fontFamily: MONO, fontSize: 12, color: C.muted }}>{s.k}</span>
            <span style={{ fontSize: 26, fontWeight: 600, lineHeight: 1, color: s.v ? s.tone : C.text, fontVariantNumeric: 'tabular-nums' }}>{home.loading && s.k !== 'Setups · 7 days' && s.k !== 'Vendors on site' ? '·' : s.v}</span>
            <span style={{ fontSize: 12, color: C.dim, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.h}</span>
          </button>
        ))}
      </div>

      <div className="so-grid">
        <div className="so-col">
          <Panel title="Setup ops board" meta={home.loading ? 'loading…' : `${work.length} open across the team · most urgent first`}
            action={<input className="so-q" value={q} onChange={e => setQ(e.target.value)} placeholder="Search PID, property, step" aria-label="Search the board" />}>
            <div className="so-tabs" role="group" aria-label="Journey phase">
              {['all', ...PHASES].map(p => (
                <button key={p} type="button" className="so-tab" aria-pressed={phase === p} onClick={() => setPhase(p)}>
                  {p === 'all' ? 'All' : p} <span style={{ opacity: 0.7, fontVariantNumeric: 'tabular-nums' }}>{count(p)}</span>
                </button>
              ))}
              <span style={{ flexBasis: '100%', height: 0 }} />
              {[['all', 'Any time'], ['overdue', 'Overdue'], ['today', 'Today'], ['soon', 'Soon']].map(([k, l]) => (
                <button key={k} type="button" className="so-tab" aria-pressed={urg === k} onClick={() => setUrg(k)}>{l}</button>
              ))}
              <button type="button" className="so-tab" aria-pressed={mineOnly} onClick={() => setMineOnly(v => !v)} title="Only properties you own">Mine only</button>
              {(phase !== 'all' || urg !== 'all' || mineOnly || q) && (
                <button type="button" className="so-tab" style={{ border: 'none', color: C.muted }} onClick={() => { setPhase('all'); setUrg('all'); setMineOnly(false); setQ('') }}>Clear</button>
              )}
            </div>
            {home.loading && !home.rows ? <div style={{ height: 160, margin: 14, borderRadius: 8, background: C.border, opacity: 0.3 }} />
              : shown.length === 0 ? <Empty>{work.length ? 'Nothing matches these filters.' : 'Nothing is waiting on setup ops right now.'}</Empty>
              : (
                <div className="so-rows">
                  {shown.slice(0, 60).map(({ r, t, phase: ph }) => (
                    <div key={`${r.pid}:${t.code}`} className="so-row">
                      <PidCell r={r} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                          <b style={{ fontWeight: 600, fontSize: 13.5 }}>{stepName(t.code, t.label)}</b>
                          <Pill urgency={t.urgency} t={t} />
                        </div>
                        <div style={{ fontSize: 11.5, color: C.muted, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {[r.property_name, ph, r.owner_email ? firstName(r.owner_email) : 'no owner',
                            r.days_to_setup != null && r.days_to_setup >= 0 && `setup ${r.days_to_setup === 0 ? 'today' : `in ${r.days_to_setup}d`}`].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <div className="so-act">
                        {t.next_action_route
                          ? <button type="button" className="so-btn" onClick={() => navigate(t.next_action_route)}>{t.next_action_label || 'Open'} ›</button>
                          : !r.is_prospect && <Link to={`/properties/${r.pid}`} className="so-link">Open ›</Link>}
                      </div>
                    </div>
                  ))}
                  {shown.length > 60 && <Empty>Showing the 60 most urgent of {shown.length}. Narrow it with the filters or search.</Empty>}
                </div>
              )}
          </Panel>

          <div id="so-site">
            <Panel title="On site & under way" meta="setups in progress — chase vendors here"
              action={<Link to="/calendar" className="so-link">Calendar ›</Link>}>
              {onSite.length === 0 ? <Empty>No setup is under way right now.</Empty> : (
                <div className="so-rows">
                  {onSite.map(({ r, t }) => {
                    const vs = vendorsToday.filter(v => (v.pids || []).includes(r.pid))
                    return (
                      <div key={r.pid} className="so-row">
                        <PidCell r={r} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                            <b style={{ fontWeight: 600, fontSize: 13.5 }}>{r.property_name}</b>
                            <span style={{ fontSize: 11.5, color: t.code === 'wo_overdue' || t.code === 'disputed' ? C.red : C.dim, fontWeight: 600 }}>{t.label || stepName(t.code)}</span>
                          </div>
                          <div style={{ fontSize: 11.5, color: C.muted, marginTop: 2 }}>
                            {vs.length ? `Today: ${vs.map(v => `${v.vendor}${v.trade ? ` (${v.trade})` : ''}`).join(', ')}` : 'No vendor booked today'}
                            {r.owner_email && ` · ${firstName(r.owner_email)}`}
                          </div>
                        </div>
                        <div className="so-act"><Link to={`/properties/${r.pid}/work-orders`} className="so-link">Work orders ›</Link></div>
                      </div>
                    )
                  })}
                </div>
              )}
            </Panel>
          </div>
        </div>

        <div className="so-col">
          <div id="so-next">
            <Panel title="Next 14 days" meta="setups, handovers, move-ins, visits"
              action={<Link to="/calendar" className="so-link">Full calendar ›</Link>}>
              {cal.loading ? <div style={{ height: 120, margin: 14, borderRadius: 8, background: C.border, opacity: 0.3 }} />
                : cal.error ? <Empty>Couldn’t load the calendar — {cal.error}</Empty>
                : days.length === 0 ? <Empty>Nothing on the calendar for the next two weeks.</Empty>
                : (
                  <div className="so-rows">
                    {days.map(([d, evs]) => (
                      <div key={d} style={{ padding: '10px 14px', display: 'grid', gap: 6 }}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                          <b style={{ fontFamily: MONO, fontSize: 12.5, color: d === today ? C.accent : C.text }}>{d === today ? 'Today' : dayLbl(d)}</b>
                          {vendorCount(d) > 0 && <span style={{ fontSize: 11, color: C.muted }}>{vendorCount(d)} vendor{vendorCount(d) === 1 ? '' : 's'} booked</span>}
                        </div>
                        {evs.map((e, i) => {
                          const [lbl, tone] = KIND[e.kind] || [e.kind, C.dim]
                          const warn = e.x?.warn
                          const inPulse = e.kind !== 'visit' && e.x?.in_pulse !== false
                          return (
                            <div key={i} style={{ display: 'grid', gridTemplateColumns: '92px minmax(0,1fr)', gap: 8, fontSize: 12.5, alignItems: 'baseline' }}>
                              <span style={{ fontSize: 11, fontWeight: 700, color: tone }}>{lbl}{e.time ? ` · ${e.time}` : ''}</span>
                              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {inPulse && e.pid ? <Link to={`/properties/${e.pid}`} className="so-link" style={{ marginRight: 6 }}>{e.pid}</Link> : null}
                                {e.name}
                                {e.x?.closed && <span style={{ color: C.green }}> · closed</span>}
                                {e.x?.done && <span style={{ color: C.green }}> · done</span>}
                                {warn && <span style={{ color: C.red }}> · {warn}</span>}
                                {e.owner && <span style={{ color: C.muted }}> · {firstName(e.owner)}</span>}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                )}
            </Panel>
          </div>
          <NewProperties />
        </div>
      </div>
    </div>
  )
}
