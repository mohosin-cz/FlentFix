import { useState, useEffect, useMemo, useCallback, Fragment } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { clean } from './MyDesk'
import { liveRows, teamLoad, STEP_NAME } from '../../utils/teamLoad'

// The admin's Team view — who is carrying what, where work is stuck, what
// slipped. Per-person load and the stuck grid come from the journey engine
// rows Home already holds (so they match the queue); the rest from
// home_team(). Test properties are left out of the team numbers.

// One typeface on Home: the nav's (Urbanist). Numbers stay aligned with tabular figures.
const MONO = "var(--font-nav, 'Urbanist', 'Poppins', sans-serif)"
const C = {
  panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', bg: 'var(--bg, #16171f)', border: 'var(--border, #2e3040)',
  text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)',
  accent: 'var(--accent, #c8963e)', green: 'var(--green, #6f9a7e)', red: 'var(--red, #b0645b)',
}
const SOFT = { red: 'rgba(158,90,82,0.16)', amber: 'rgba(160,132,82,0.16)', green: 'rgba(94,138,110,0.16)' }
// matte: the Team view is read at a glance, so status colours are muted,
// not neon — the same red / amber / green, with the saturation taken out
const M = { red: '#b0645b', amber: '#a8895a', green: '#6f9a7e' }
const WAIT = [['setup_ops', 'Setup ops'], ['landlord', 'Landlord'], ['vendor', 'Vendor'], ['supply', 'Supply']]
const METRICS = [['insp_to_sent', 'Inspection → estimate sent'], ['sent_to_approved', 'Sent → approved'], ['setup_to_closed', 'Setup → closed']]

const CSS = `
.tv{display:grid;gap:14px;padding:16px 20px 4px}
.tv-strip{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px}
.tv-grid{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(0,1fr);gap:14px;align-items:start}
.tv-col{display:grid;gap:14px;min-width:0}
.tv-money{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:12px 14px}
.tv table{width:100%;border-collapse:collapse;font-size:13px}
.tv th{font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-size:12px;color:var(--text-muted,#6b6d82);text-align:left;font-weight:700;padding:9px 14px;border-bottom:1px solid var(--border,#2e3040);white-space:nowrap}
.tv td{padding:10px 14px;border-bottom:1px solid var(--border,#2e3040);white-space:nowrap;vertical-align:middle}
.tv tr:last-child td{border-bottom:0}
.tv .n{font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-variant-numeric:tabular-nums}
.tv-rows>*+*{border-top:1px solid var(--border,#2e3040)}
.tv-link{font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-size:12px;font-weight:700;color:var(--accent,#c8963e);text-decoration:none;white-space:nowrap;padding:4px 0}
.tv-link:hover{text-decoration:underline}
.tv-btn{min-height:32px;padding:0 11px;border-radius:8px;font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-size:11.5px;font-weight:700;white-space:nowrap;cursor:pointer;border:1px solid var(--border,#2e3040);background:var(--bg-input,#252731);color:var(--text-dim,#9394a8)}
.tv-na-list{display:none}
@media (max-width:1100px){.tv-grid{grid-template-columns:minmax(0,1fr)}}
.tv-na-icon{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;border:1px solid var(--border,#2e3040);background:transparent;color:var(--text-muted,#6b6d82);cursor:pointer;padding:0}
.tv-na-row{cursor:pointer}.tv-na-row:hover{background:var(--bg-input,#252731)}.tv-na-row:focus-visible{outline:2px solid var(--accent,#c8963e);outline-offset:-2px}
.tv-na-icon:hover{color:var(--accent,#c8963e);border-color:var(--accent,#c8963e)}
.tv-na-q{width:118px;height:30px;padding:0 24px 0 9px;border-radius:8px;background:var(--bg-input,#252731);color:var(--text,#e8e8f0);font-size:12.5px;font-family:inherit;outline:none}
@media (max-width:720px){.tv-na-table{display:none}.tv-na-list{display:block}.tv-na-q{width:132px;height:36px;font-size:16px}.tv-na-icon{width:36px;height:36px}}
@media (max-width:720px){
  .tv{padding:12px 12px 4px}
  .tv-strip{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:minmax(128px,1fr);overflow-x:auto;padding-bottom:4px}
  .tv-money{grid-template-columns:minmax(0,1fr)}
  .tv-btn{min-height:40px}
}`

const first = (email) => { const s = (email || '').split('@')[0]; return s ? s[0].toUpperCase() + s.slice(1) : '—' }
const inr = (n) => { const v = Math.round(Number(n || 0)); return v >= 100000 ? `₹${(v / 100000).toFixed(2).replace(/\.?0+$/, '')} L` : '₹' + v.toLocaleString('en-IN') }
function ago(at) {
  if (!at) return '—'
  const m = Math.round((Date.now() - new Date(at).getTime()) / 60000)
  if (m < 2) return 'now'; if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60); if (h < 24) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}
const days = (v) => v == null ? null : v < 1 ? '<1d' : `${Math.round(v * 10) / 10}d`

function Panel({ title, meta, action, children }) {
  return (
    <section style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '11px 14px', borderBottom: `1px solid ${C.border}`, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontFamily: MONO, fontSize: 13.5, color: C.text, fontWeight: 600 }}>{title}</h2>
        {meta && <span style={{ fontFamily: MONO, fontSize: 11, color: C.muted }}>{meta}</span>}
        {action && <span style={{ marginLeft: 'auto', alignSelf: 'center' }}>{action}</span>}
      </div>
      {children}
    </section>
  )
}
const Empty = ({ children }) => <div style={{ padding: '12px 14px', fontSize: 12.5, color: C.muted }}>{children}</div>
const Scroll = ({ children }) => <div style={{ overflowX: 'auto' }}>{children}</div>

// ── New in the Holy Grail ──────────────────────────────────────────────────
// Every PID added to the sheet's Properties tab, newest first, with its key
// handover and rent start dates. Only recent additions (first seen in the last
// 30 days), newest on top, and only until their rent starts — on the rent start
// date a property leaves the card. The search icon in the corner finds any PID
// in the sheet, on the card or not. The Apps Script (scripts/holy-grail-sync.gs)
// sends the whole tab every 5 minutes and Pulse marks a PID new the first time
// it sees it (sheet_properties.first_seen_at), so nothing added is skipped even
// when a run fails. The header says how fresh that is and goes amber if the
// sync has stopped.
const SHEET_STALE_MIN = 20
const RECENT_DAYS = 30
const MAX_HITS = 8
const dShort = (d) => d ? new Date(d + 'T00:00:00+05:30').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : null
function rel(d) {
  if (!d) return ''
  const today = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) + 'T00:00:00+05:30')
  const n = Math.round((new Date(d + 'T00:00:00+05:30') - today) / 864e5)
  if (n === 0) return 'today'
  return n > 0 ? `in ${n}d` : `${-n}d ago`
}
function SheetDate({ d }) {
  if (!d) return <td style={{ color: C.muted, fontSize: 12 }}>not set</td>
  const r = rel(d), future = r.startsWith('in') || r === 'today'
  return <td className="n">{dShort(d)}<span style={{ color: future ? M.amber : C.muted, fontSize: 11 }}> · {r}</span></td>
}

// What a click on a card row opens: where it is, which flat, whose it is and
// how to reach them. The PoC contact comes from a staff-only table, so a
// view-only user sees that it exists but not the number.
function telLinks(phone) {
  return String(phone).split(/[,/;]|\bor\b/i).map(x => x.trim()).filter(Boolean).map((num, i) => {
    const d = num.replace(/\D/g, '')
    const wa = d.length === 10 ? '91' + d : d.length >= 11 ? d : ''
    return (
      <span key={i} style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', marginRight: 10 }}>
        <a href={`tel:${num.replace(/[^\d+]/g, '')}`} className="tv-link" onClick={e => e.stopPropagation()}>{num}</a>
        {wa && <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className="tv-link" style={{ color: M.green }} onClick={e => e.stopPropagation()}>WhatsApp</a>}
      </span>
    )
  })
}
function SheetDetails({ r, contact, contactState, inPulse }) {
  const mapOk = r.maps_url && /^https?:\/\//i.test(r.maps_url)
  const none = <span style={{ color: C.muted }}>not in the sheet</span>
  const pocMissing = contactState === 'hidden' ? <span style={{ color: C.muted }}>staff only</span>
    : contactState === 'waiting' ? <span style={{ color: M.amber }}>arrives with the next sync</span> : none
  const items = [
    ['Google Maps', mapOk
      ? <a href={r.maps_url} target="_blank" rel="noopener noreferrer" className="tv-link" onClick={e => e.stopPropagation()}>Open location ↗</a>
      : (r.maps_url ? <span>{r.maps_url} <span style={{ color: C.muted }}>(no link in the sheet)</span></span> : none)],
    ['Flat', [r.flat_no && `Flat ${r.flat_no}`, r.floor && `floor ${r.floor}`].filter(Boolean).join(' · ') || none],
    ['Owner', r.landlord_name || none],
    ['Point of contact', contact?.poc_name || (contact ? none : pocMissing)],
    ['Phone', contact?.poc_phone ? telLinks(contact.poc_phone) : (contact ? none : pocMissing)],
    ['Email', contact?.poc_email
      ? <a href={`mailto:${contact.poc_email}`} className="tv-link" style={{ wordBreak: 'break-all' }} onClick={e => e.stopPropagation()}>{contact.poc_email}</a>
      : (contact ? none : pocMissing)],
  ]
  return (
    <div style={{ background: C.bg, borderTop: `1px solid ${C.border}`, padding: '12px 14px', display: 'grid', gap: 10, cursor: 'default' }} onClick={e => e.stopPropagation()}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px 18px' }}>
        {items.map(([k, v]) => (
          <div key={k} style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11, color: C.muted, marginBottom: 2 }}>{k}</div>
            <div style={{ fontSize: 13, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{v}</div>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 11.5, color: C.muted }}>
        {inPulse ? <Link to={`/properties/${r.pid}`} className="tv-link">Open PID {r.pid} in Pulse ›</Link> : `PID ${r.pid} isn't in Pulse yet`}
        {r.units && ` · ${r.units} unit${r.units === '1' ? '' : 's'}`}
      </div>
    </div>
  )
}

function SheetAdditions() {
  const [st, setSt] = useState({ contactMap: new Map(), contactState: 'waiting', loading: true, error: null, rows: [], inPulse: new Set(), live: null, csv: null, now: 0, today: '' })
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const [open, setOpen] = useState(null)       // the PID whose details are showing
  const closeSearch = () => { setQ(''); setSearching(false) }
  const toggle = (pid) => setOpen(o => o === pid ? null : pid)
  const onKey = (pid) => (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(pid) } }

  const load = useCallback(async () => {
    const [sp, live, csv] = await Promise.all([
      supabase.from('sheet_properties')
        .select('pid, property_name, units, landlord_name, flat_no, floor, maps_url, key_handover_date, rent_start_date, first_seen_at')
        .order('first_seen_at', { ascending: false }).limit(2000),
      supabase.from('sheet_sync_runs').select('ran_at, rows_received, rows_new').eq('source', 'live').order('ran_at', { ascending: false }).limit(1),
      supabase.from('sheet_sync_runs').select('ran_at').neq('source', 'live').order('ran_at', { ascending: false }).limit(1),
    ])
    if (sp.error) { setSt(s => ({ ...s, loading: false, error: sp.error.message })); return }
    // newest first; PIDs that arrived in the same run by PID, highest on top
    const rows = [...(sp.data || [])].sort((a, b) => (b.first_seen_at || '').localeCompare(a.first_seen_at || '') || Number(b.pid) - Number(a.pid))
    const [{ data: props }, contacts, staff] = await Promise.all([
      supabase.from('properties').select('pid').in('pid', rows.map(r => r.pid)).is('deleted_at', null),
      supabase.from('sheet_property_contacts').select('pid, poc_name, poc_phone, poc_email'),
      supabase.rpc('pulse_is_staff'),
    ])
    const contactMap = new Map((contacts.data || []).map(c => [String(c.pid), c]))
    // view-only users can't read contacts; an empty table means the sync hasn't brought them yet
    const contactState = staff.data === false ? 'hidden' : contactMap.size ? 'ready' : 'waiting'
    setSt({ contactMap, contactState, now: Date.now(), today: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), loading: false, error: null, rows, inPulse: new Set((props || []).map(p => String(p.pid))), live: live.data?.[0] || null, csv: csv.data?.[0] || null })
  }, [])

  useEffect(() => {
    load()
    // the sheet is checked every 5 minutes; look again every 2 while Home is open
    const id = setInterval(() => { if (document.visibilityState === 'visible') load() }, 120000)
    const onVis = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVis) }
  }, [load])

  const liveAge = st.live ? (st.now - new Date(st.live.ran_at).getTime()) / 60000 : null
  const health = !st.live
    ? { tone: M.amber, text: `live sync not connected yet · last import ${st.csv ? ago(st.csv.ran_at) : 'never'}` }
    : liveAge > SHEET_STALE_MIN
      ? { tone: M.amber, text: `last sync ${ago(st.live.ran_at)} — the sheet check has stopped` }
      : { tone: C.muted, text: `from the Holy Grail · checked ${ago(st.live.ran_at)}` }

  const week = st.now - 7 * 864e5
  // recently added AND rent not started yet (no rent date yet counts as not started);
  // rows already arrive newest first
  const upcoming = st.rows.filter(r =>
    new Date(r.first_seen_at).getTime() >= st.now - RECENT_DAYS * 864e5 &&
    (!r.rent_start_date || r.rent_start_date > st.today))
  const fresh = upcoming.filter(r => new Date(r.first_seen_at).getTime() >= week).length
  const needle = q.trim().toLowerCase()
  // search covers the whole sheet. A number is a PID: that exact PID, else PIDs
  // starting with it; words match the property or landlord name.
  const hits = !needle ? null : (/^\d+$/.test(needle)
    ? (st.rows.filter(r => r.pid === needle).length ? st.rows.filter(r => r.pid === needle) : st.rows.filter(r => r.pid.startsWith(needle)))
    : st.rows.filter(r => `${r.property_name || ''} ${r.landlord_name || ''}`.toLowerCase().includes(needle))
  ).sort((a, b) => Number(b.pid) - Number(a.pid)).slice(0, MAX_HITS)
  const shown = hits || upcoming
  const started = (r) => r.rent_start_date && r.rent_start_date <= st.today
  const subLine = (r, inPulse) => [
    r.units && `${r.units} unit${r.units === '1' ? '' : 's'}`,
    hits && r.flat_no && `flat ${r.flat_no}${r.floor ? `, floor ${r.floor}` : ''}`,
    r.landlord_name,
    !inPulse && 'not in Pulse yet',
    hits && started(r) && 'rent started — off the card',
  ].filter(Boolean)

  return (
    <Panel title={<>New properties{!st.loading && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, color: C.dim }}>{upcoming.length} until rent start</span>}{fresh > 0 && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, color: M.green }}>{fresh} this week</span>}</>}
      meta={<span style={{ color: health.tone }}>{health.text}</span>}
      action={st.rows.length > 0 && (searching ? (
        <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') closeSearch() }} placeholder="PID" aria-label="Find a PID in the Holy Grail" inputMode="search"
            className="tv-na-q" style={{ border: `1px solid ${C.accent}` }} />
          <button type="button" onClick={closeSearch} aria-label="Close search" style={{ position: 'absolute', right: 2, background: 'none', border: 'none', color: C.muted, cursor: 'pointer', fontSize: 15, padding: '4px 6px', minHeight: 30 }}>×</button>
        </span>
      ) : (
        <button type="button" className="tv-na-icon" onClick={() => setSearching(true)} aria-label="Find a PID" title="Find a PID">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        </button>
      ))}>
      {st.loading ? <div style={{ height: 120, margin: 14, borderRadius: 8, background: C.border, opacity: 0.3 }} />
        : st.error ? <Empty>{/key_handover_date|rent_start_date|does not exist/i.test(st.error) ? 'This card appears once the holy_grail_live migration is applied.' : `Couldn't load the sheet copy — ${st.error}`}</Empty>
        : st.rows.length === 0 ? <Empty>No properties from the Holy Grail yet.</Empty>
        : <>
          {hits && <div style={{ padding: '8px 14px 0', fontSize: 11.5, color: C.muted }}>{hits.length ? `Searching the whole sheet · ${hits.length}${hits.length === MAX_HITS ? '+' : ''} found` : ''}</div>}
          {shown.length === 0 ? <Empty>{hits ? `No PID or property matches “${q}” in the Holy Grail.` : `No properties added in the last ${RECENT_DAYS} days are waiting on rent start.`}</Empty> : (
            <div className="tv-na-table"><Scroll><table>
              <thead><tr><th>PID</th><th>Property</th><th>Key handover</th><th>Rent start</th><th>Added</th></tr></thead>
              <tbody>{shown.map(r => {
                const isNew = new Date(r.first_seen_at).getTime() >= week
                const inPulse = st.inPulse.has(String(r.pid))
                const isOpen = open === r.pid
                return (
                  <Fragment key={r.pid}>
                  <tr className="tv-na-row" tabIndex={0} aria-expanded={isOpen} onClick={() => toggle(r.pid)} onKeyDown={onKey(r.pid)}
                    style={isOpen ? { background: C.input } : undefined}>
                    <td className="n">
                      {inPulse
                        ? <Link to={`/properties/${r.pid}`} className="tv-link" onClick={e => e.stopPropagation()}>{r.pid}</Link>
                        : <span style={{ fontWeight: 700, color: C.accent }}>{r.pid}</span>}
                    </td>
                    <td style={{ whiteSpace: 'normal', minWidth: 190 }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
                        <b style={{ fontWeight: 600 }}>{r.property_name || '—'}</b>
                        {isNew && <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.06em', color: M.green, background: SOFT.green, padding: '1px 6px', borderRadius: 999 }}>NEW</span>}
                      </div>
                      <div style={{ fontSize: 11.5, color: C.muted }}>
                        {subLine(r, inPulse).join(' · ')}
                      </div>
                    </td>
                    <SheetDate d={r.key_handover_date} />
                    <SheetDate d={r.rent_start_date} />
                    <td className="n" style={{ color: C.muted, fontSize: 11.5 }} title={new Date(r.first_seen_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}>
                      {ago(r.first_seen_at)}<span aria-hidden="true" style={{ display: 'inline-block', marginLeft: 10, transition: 'transform .15s', transform: isOpen ? 'rotate(180deg)' : 'none' }}>▾</span>
                    </td>
                  </tr>
                  {isOpen && <tr><td colSpan={5} style={{ padding: 0, whiteSpace: 'normal' }}>
                    <SheetDetails r={r} contact={st.contactMap.get(String(r.pid))} contactState={st.contactState} inPulse={inPulse} />
                  </td></tr>}
                  </Fragment>
                )
              })}</tbody>
            </table></Scroll></div>
          )}
          {/* phones: the dates are the point, so they sit under the name instead of off to the right */}
          {shown.length > 0 && (
            <div className="tv-na-list tv-rows">{shown.map(r => {
              const isNew = new Date(r.first_seen_at).getTime() >= week
              const inPulse = st.inPulse.has(String(r.pid))
              const isOpen = open === r.pid
              return (
                <div key={r.pid}>
                <div role="button" tabIndex={0} aria-expanded={isOpen} onClick={() => toggle(r.pid)} onKeyDown={onKey(r.pid)}
                  style={{ padding: '11px 14px', display: 'grid', gap: 5, cursor: 'pointer', background: isOpen ? C.input : undefined, WebkitTapHighlightColor: 'transparent' }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                    {inPulse
                      ? <Link to={`/properties/${r.pid}`} className="tv-link" style={{ padding: 0 }} onClick={e => e.stopPropagation()}>{r.pid}</Link>
                      : <span className="n" style={{ fontWeight: 700, color: C.accent, fontSize: 12 }}>{r.pid}</span>}
                    <b style={{ fontWeight: 600, fontSize: 13.5 }}>{r.property_name || '—'}</b>
                    {isNew && <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.06em', color: M.green, background: SOFT.green, padding: '1px 6px', borderRadius: 999 }}>NEW</span>}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    {[['Key handover', r.key_handover_date], ['Rent start', r.rent_start_date]].map(([l, d]) => {
                      const rr = rel(d), future = rr.startsWith('in') || rr === 'today'
                      return (
                        <div key={l} style={{ background: C.input, borderRadius: 8, padding: '7px 9px', minWidth: 0 }}>
                          <div style={{ fontSize: 11, color: C.muted }}>{l}</div>
                          {d ? <div className="n" style={{ fontSize: 13, fontWeight: 600 }}>{dShort(d)}<div style={{ fontSize: 11, fontWeight: 500, color: future ? M.amber : C.muted }}>{rr}</div></div>
                             : <div style={{ fontSize: 12.5, color: C.muted }}>not set</div>}
                        </div>
                      )
                    })}
                  </div>
                  <div style={{ fontSize: 11.5, color: C.muted }}>
                    {[...subLine(r, inPulse), `added ${ago(r.first_seen_at)}`].join(' · ')}
                    <span style={{ float: 'right', color: C.accent, fontWeight: 700 }}>{isOpen ? 'Less ▴' : 'Details ▾'}</span>
                  </div>
                </div>
                {isOpen && <SheetDetails r={r} contact={st.contactMap.get(String(r.pid))} contactState={st.contactState} inPulse={inPulse} />}
                </div>
              )
            })}</div>
          )}
        </>}
    </Panel>
  )
}

export function useTeam(enabled) {
  const [state, setState] = useState({ loading: true, error: null, data: null })
  const load = useCallback(async () => {
    if (!enabled) return
    const { data, error } = await supabase.rpc('home_team')
    setState({ loading: false, error: error ? error.message : null, data })
  }, [enabled])
  useEffect(() => { load() }, [load])
  return { ...state, reload: load }
}

export default function TeamView({ home, team, onViewDesk, onPickView, queue }) {
  const navigate = useNavigate()
  const t = team.data
  const rows = useMemo(() => liveRows(home.rows), [home.rows])
  const owners = t?.owners || {}

  const people = useMemo(() => t ? teamLoad(t.people, rows, owners) : [], [t, rows, owners])

  const stuck = useMemo(() => {
    const m = new Map()
    for (const r of rows) for (const th of (r.open_threads || [])) {
      if (th.urgency === 'done') continue
      const w = th.waiting_on || th.blocked_on || 'setup_ops'
      const k = th.code || th.label
      if (!m.has(k)) m.set(k, { label: STEP_NAME[th.code] || th.label || th.code, stage: th.stage_no ?? 99, cells: {} })
      const row = m.get(k); (row.cells[w] ||= []).push({ pid: r.pid, overdue: th.urgency === 'overdue' })
    }
    return [...m.values()].sort((a, b) => a.stage - b.stage)
  }, [rows])

  if (team.error) return <div className="tv"><style>{CSS}</style><Empty>{/home_team|does not exist|schema cache/i.test(team.error) ? 'The team view appears once the home_team migration is applied.' : `Couldn't load the team view — ${team.error}`}</Empty></div>
  if (team.loading || !t || home.loading) return <div className="tv" aria-busy="true"><style>{CSS}</style><div style={{ height: 76, borderRadius: 10, background: C.border, opacity: 0.35 }} /></div>

  const live = rows.filter(r => r.urgency !== 'done' && !r.is_prospect)
  const unowned = rows.filter(r => !r.is_prospect && !owners[r.pid])
  const unownedMoving = unowned.filter(r => r.urgency !== 'done' && (r.age_days ?? 999) <= 30)
  const verifyAll = t.people.reduce((s, p) => s + (p.verify || 0), 0)
  const oldestVerify = t.people.map(p => p.verify_oldest).filter(Boolean).sort()[0]
  const overdueBy = people.filter(p => p.overdue).map(p => `${p.overdue} ${first(p.email)}`).join(' · ')
  const stats = [
    { k: 'Live properties', v: live.length, h: `${rows.length - live.length} done or quiet`, go: () => onPickView('all') },
    { k: 'Overdue', v: rows.filter(r => r.urgency === 'overdue').length, tone: M.red, h: overdueBy || 'none', go: () => onPickView('overdue') },
    { k: 'Setups this week', v: rows.filter(r => r.days_to_setup != null && r.days_to_setup >= 0 && r.days_to_setup <= 6).length, h: people.filter(p => p.setups).map(p => `${p.setups} ${first(p.email)}`).join(' · ') || 'none dated', go: () => onPickView('setups') },
    { k: 'To verify', v: verifyAll, tone: verifyAll ? M.amber : C.text, h: oldestVerify ? `oldest ${ago(oldestVerify)}` : 'all clear' },
    { k: 'Unowned', v: unowned.length, tone: unownedMoving.length ? M.amber : C.text, h: `${unownedMoving.length} moving this month`, go: () => onPickView('unowned') },
  ]
  const maxOwned = Math.max(1, ...people.map(p => p.owned))
  const speedOf = (email, k) => t.speed.find(s => s.email === email && s.k === k)

  return (
    <div className="tv">
      <style>{CSS}</style>
      <div className="tv-strip">
        {stats.map(s => (
          <button key={s.k} type="button" onClick={s.go} disabled={!s.go}
            style={{ textAlign: 'left', background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, padding: '11px 13px', display: 'grid', gap: 4, cursor: s.go ? 'pointer' : 'default', color: C.text, minWidth: 0 }}>
            <span style={{ fontFamily: MONO, fontSize: 12, color: C.muted }}>{s.k}</span>
            <span style={{ fontSize: 26, fontWeight: 600, lineHeight: 1, color: s.v ? (s.tone || C.text) : C.text, fontVariantNumeric: 'tabular-nums' }}>{s.v}</span>
            <span style={{ fontSize: 12, color: C.dim, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.h}</span>
          </button>
        ))}
      </div>

      <div className="tv-grid">
        <div className="tv-col">
          <Panel title="Team load" meta="who is carrying what · bar: on them / others due or late / quiet"
            action={<Link to="/team/load" className="tv-link">Full breakdown ›</Link>}>
            <Scroll><table>
              <thead><tr><th>Person</th><th>Owns</th><th>Load</th><th>Overdue</th><th>Due today</th><th>Setups wk</th><th>To verify</th><th>Last active</th><th></th></tr></thead>
              <tbody>{people.map(p => (
                <tr key={p.email}>
                  <td><b>{first(p.email)}</b></td>
                  <td className="n">{p.owned}</td>
                  <td>
                    <span title={`${p.onThem} on them · ${p.onOthers} on others, due or late · ${p.quiet} quiet — someone else has it, on time`}
                      style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', background: C.input, width: Math.max(24, Math.round(140 * p.owned / maxOwned)) }}>
                      {[[p.onThem, M.red], [p.onOthers, M.amber], [p.quiet, M.green]].map(([v, col], i) => <i key={i} style={{ display: 'block', height: '100%', width: `${p.owned ? 100 * v / p.owned : 0}%`, background: col }} />)}
                    </span>
                  </td>
                  <td className="n" style={{ color: p.overdue ? M.red : undefined }}>{p.overdue}</td>
                  <td className="n">{p.today}</td>
                  <td className="n">{p.setups}</td>
                  <td className="n" style={{ color: p.verify ? M.amber : undefined }} title={p.verify_oldest ? `oldest closed ${ago(p.verify_oldest)}` : ''}>{p.verify}{p.verify_oldest ? <span style={{ color: C.muted, fontSize: 11 }}> · {ago(p.verify_oldest)}</span> : ''}</td>
                  <td className="n" style={{ color: C.muted, fontSize: 11.5 }}>{ago(p.last_active)}</td>
                  <td><button type="button" className="tv-btn" onClick={() => onViewDesk(p.email)}>Their desk ›</button></td>
                </tr>
              ))}</tbody>
            </table></Scroll>
          </Panel>

          <SheetAdditions />

          <Panel title="Speed per person" meta="median days, last 60 days (vs the 60 before) · n = how many · still waiting counts the slow ones">
            <Scroll><table>
              <thead><tr><th>Person</th>{METRICS.map(([k, l]) => <th key={k}>{l}</th>)}</tr></thead>
              <tbody>{people.map(p => (
                <tr key={p.email}>
                  <td><b>{first(p.email)}</b></td>
                  {METRICS.map(([k]) => {
                    const s = speedOf(p.email, k)
                    if (!s || (!s.now_n && !s.open_n)) return <td key={k} style={{ color: C.muted, fontSize: 12 }}>no data yet</td>
                    const delta = s.now != null && s.prev != null && s.prev_n ? s.now - s.prev : null
                    return (
                      <td key={k}>
                        <span className="n" style={{ fontWeight: 700 }}>{s.now_n ? days(s.now) : '—'}</span>
                        {s.now_n > 0 && <span className="n" style={{ color: C.muted, fontSize: 11 }}> n={s.now_n}</span>}
                        {delta != null && Math.abs(delta) >= 0.5 && <span className="n" style={{ fontSize: 11, marginLeft: 6, color: delta > 0 ? M.red : M.green }}>{delta > 0 ? '+' : '−'}{Math.abs(Math.round(delta * 10) / 10)}d</span>}
                        {s.open_n > 0 && <div className="n" style={{ fontSize: 11, color: M.amber }}>{s.open_n} still waiting</div>}
                      </td>
                    )
                  })}
                </tr>
              ))}</tbody>
            </table></Scroll>
          </Panel>

          <Panel title="Where things are stuck" meta="open items by step × who it waits on · hover a number for the PIDs">
            {stuck.length === 0 ? <Empty>Nothing open.</Empty> : (
              <Scroll><table>
                <thead><tr><th>Step</th>{WAIT.map(([k, l]) => <th key={k} style={{ textAlign: 'center' }}>{l}</th>)}</tr></thead>
                <tbody>{stuck.map(s => (
                  <tr key={s.label}>
                    <td style={{ whiteSpace: 'normal', minWidth: 180 }}>{s.label}</td>
                    {WAIT.map(([k]) => {
                      const c = s.cells[k] || []
                      const od = c.filter(x => x.overdue).length
                      return (
                        <td key={k} className="n" style={{ textAlign: 'center' }} title={c.map(x => x.pid + (x.overdue ? ' (overdue)' : '')).join(', ')}>
                          {c.length ? <span style={{ display: 'inline-block', minWidth: 26, padding: '2px 6px', borderRadius: 6, background: od ? SOFT.red : SOFT.amber, color: od ? M.red : M.amber }}>{c.length}</span> : <span style={{ color: C.muted }}>·</span>}
                        </td>
                      )
                    })}
                  </tr>
                ))}</tbody>
              </table></Scroll>
            )}
          </Panel>
          {queue}
        </div>

        <div className="tv-col">
          <MoneyAtRisk money={t.money} navigate={navigate} />

          <ExploreFunnel f={t.funnel} calls={t.calls || []} people={people.map(p => p.email)} />

          <Exceptions list={t.exceptions} navigate={navigate} />

          <Panel title="Vendor reliability" meta="last 60 days">
            {t.vendors.length === 0 ? <Empty>No vendor work in the last 60 days.</Empty> : (
              <Scroll><table>
                <thead><tr><th>Vendor</th><th>Items</th><th>Sent back</th><th>Days to close</th><th title="Setup days they were assigned to but did not punch in">No-show</th></tr></thead>
                <tbody>{t.vendors.map(v => {
                  const back = v.closed ? Math.round(100 * v.sent_back / v.closed) : null
                  return (
                    <tr key={v.id}>
                      <td><b>{v.name}</b> <span style={{ color: C.muted, fontFamily: MONO, fontSize: 11 }}>{v.trade}</span></td>
                      <td className="n">{v.closed}/{v.items}</td>
                      <td className="n" style={{ color: back >= 15 ? M.red : back > 0 ? M.amber : undefined }}>{back == null ? '—' : `${back}%`}</td>
                      <td className="n">{days(v.days_to_close) || '—'}</td>
                      <td className="n" style={{ color: v.noshow_missed ? M.red : C.muted }}>{v.noshow_chances ? `${v.noshow_missed} of ${v.noshow_chances}` : <span title="No setup days with this vendor assigned yet">—</span>}</td>
                    </tr>
                  )
                })}</tbody>
              </table></Scroll>
            )}
          </Panel>

        </div>
      </div>
    </div>
  )
}

// Exploratory work, end to end: raised → visited → decided → approved → set up,
// and how often each person's verdict matched supply's call — over the last
// 1, 3 or 6 months. Three months comes with the Team view; the others are
// fetched when picked, and the choice is remembered on this device.
const WINDOWS = [[30, '1 month'], [90, '3 months'], [180, '6 months']]
function ExploreFunnel({ f: f90, calls: calls90, people }) {
  const [days, setDays] = useState(() => { try { return Number(localStorage.getItem('pulse.team.explore.days')) || 90 } catch { return 90 } })
  const [other, setOther] = useState({})        // days → { funnel, calls }
  useEffect(() => { try { localStorage.setItem('pulse.team.explore.days', String(days)) } catch { /* private window */ } }, [days])
  useEffect(() => {
    if (days === 90 || other[days]) return undefined
    let alive = true
    supabase.rpc('home_explore_funnel', { p_days: days }).then(({ data, error }) => {
      if (!alive) return
      setOther(o => ({ ...o, [days]: error || !data ? { failed: true } : data }))
    })
    return () => { alive = false }
  }, [days, other])
  const loadingDays = days !== 90 && !other[days] ? days : null
  const f = days === 90 ? f90 : other[days]?.funnel || f90
  const calls = days === 90 ? calls90 : other[days]?.calls || calls90
  if (!f) return null
  const steps = [['Raised', f.raised], ['Visited', f.visited], ['Decided', f.decided], ['Approved', f.approved], ['Set up', f.set_up]]
  const max = Math.max(1, f.raised || 0)
  const mine = calls.filter(c => people.includes(c.email))
  const others = calls.filter(c => !people.includes(c.email))
  return (
    <Panel title="Exploratory" action={
      <span role="group" aria-label="Window" style={{ display: 'inline-flex', gap: 2, padding: 2, borderRadius: 8, background: C.input }}>
        {WINDOWS.map(([d, l]) => (
          <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}
            style={{ border: 'none', borderRadius: 6, padding: '4px 9px', fontFamily: MONO, fontSize: 11.5, cursor: 'pointer', background: days === d ? C.panel : 'transparent', color: days === d ? C.text : C.muted, fontWeight: days === d ? 600 : 500 }}>
            {loadingDays === d ? '…' : l}
          </button>
        ))}
      </span>
    } meta={[f.raise_to_visit != null && `visited ~${Math.round(f.raise_to_visit)}d after raised`, f.visit_to_decision != null && `decided ~${Math.round(f.visit_to_decision)}d after the visit`].filter(Boolean).join(' · ')}>
      <div style={{ padding: '12px 14px', display: 'grid', gap: 6 }}>
        {steps.map(([k, v], i) => (
          <div key={k} style={{ display: 'grid', gridTemplateColumns: '78px 1fr 90px', gap: 10, alignItems: 'center' }}>
            <span style={{ fontFamily: MONO, fontSize: 11, color: C.muted, }}>{k}</span>
            <span style={{ height: 10, borderRadius: 5, background: C.input, overflow: 'hidden' }}><i style={{ display: 'block', height: '100%', width: `${Math.round(100 * (v || 0) / max)}%`, background: i === 4 ? M.green : '#9e5a52', opacity: 1 - i * 0.12 }} /></span>
            <span className="n" style={{ fontSize: 12.5 }}><b>{v || 0}</b>{i > 0 && steps[i - 1][1] ? <span style={{ color: C.muted, fontSize: 11 }}> · {Math.round(100 * (v || 0) / steps[i - 1][1])}%</span> : ''}</span>
          </div>
        ))}
      </div>
      <div style={{ borderTop: `1px solid ${C.border}`, padding: '10px 14px', display: 'grid', gap: 6 }}>
        <div style={{ fontFamily: MONO, fontSize: 12, color: C.muted, }}>Whose calls match supply’s</div>
        {mine.length === 0 && <div style={{ fontSize: 12.5, color: C.muted }}>No decided visits with a verdict yet.</div>}
        {[...mine, ...others].map(c => (
          <div key={c.email} title={(c.misses || []).map(m => `${m.name}: said ${m.said === 'go' ? 'Accept' : 'Reject'}, supply ${m.supply}`).join('\n')}
            style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 13, opacity: people.includes(c.email) ? 1 : 0.6 }}>
            <b style={{ minWidth: 80 }}>{first(c.email)}</b>
            <span className="n" style={{ color: c.match === c.n ? M.green : M.amber }}>{c.match} of {c.n}</span>
            {(c.misses || []).length > 0 && <span style={{ fontFamily: MONO, fontSize: 11, color: C.muted }}>· {c.misses.map(m => m.name).join(', ')}</span>}
            {!people.includes(c.email) && <span style={{ fontFamily: MONO, fontSize: 12, color: C.muted }}>supply / other</span>}
          </div>
        ))}
        <div style={{ fontFamily: MONO, fontSize: 12, color: C.muted }}>A verdict is the visitor’s Accept / Reject in Pulse, or the outcome they recorded in Stage. Counts visits raised in the window.</div>
      </div>
    </Panel>
  )
}

// Money at risk: three buckets, each opening into its properties — the split,
// whose they are, how long, and a straight link to the estimate or invoice.
const MONEY = [
  ['with_landlords', 'With landlords', 'undecided estimates, sent in 60 days'],
  ['not_invoiced', 'Approved, not invoiced', 'final estimates with no invoice yet'],
  ['closed_no_invoice', 'Closed, no invoice', 'approved value, last 30 days'],
]
const NO_INV = { no_billable_work: 'No billable work', landlord_paid_direct: 'Landlord paid directly', goodwill: 'Goodwill', other: 'Other' }
const daysSince = (at) => at ? Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 86400000)) : null
function MoneyAtRisk({ money, navigate }) {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem('pulse.team.money') || '' } catch { return '' } })
  useEffect(() => { try { localStorage.setItem('pulse.team.money', open) } catch { /* private window */ } }, [open])
  const m = open ? money?.[open] : null
  const items = m?.items || []
  const max = Math.max(1, ...items.map(i => Number(i.value) || 0))
  const link = { background: 'none', border: `1px solid ${C.border}`, borderRadius: 7, padding: '4px 9px', fontFamily: MONO, fontSize: 11.5, fontWeight: 700, color: C.dim, cursor: 'pointer', whiteSpace: 'nowrap' }
  return (
    <Panel title="Money at risk" meta={open ? 'tap the tile again to close' : 'tap a tile to see the properties in it'}>
      <div className="tv-money">
        {MONEY.map(([k, label, h]) => {
          const b = money?.[k]
          const on = open === k
          return (
            <button key={k} type="button" aria-expanded={on} onClick={() => setOpen(on ? '' : k)} disabled={!b?.n}
              style={{ textAlign: 'left', border: `1px solid ${on ? C.accent : C.border}`, borderRadius: 9, padding: '11px 12px', background: on ? 'rgba(200,150,62,0.08)' : C.bg, display: 'grid', gap: 4, color: C.text, cursor: b?.n ? 'pointer' : 'default', fontFamily: MONO }}>
              <span style={{ fontSize: 12, color: C.muted }}>{label}{b?.n ? (on ? ' ▾' : ' ▸') : ''}</span>
              <span style={{ fontSize: 21, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{inr(b?.value)}</span>
              <span style={{ fontSize: 12, color: C.dim }}>{b?.n || 0} propert{b?.n === 1 ? 'y' : 'ies'} · {h}</span>
            </button>
          )
        })}
      </div>
      {open && (
        <div className="tv-rows" style={{ borderTop: `1px solid ${C.border}` }}>
          {items.length === 0 && <Empty>Nothing in this bucket.</Empty>}
          {items.map(it => {
            const v = Number(it.value) || 0
            const share = m.value ? Math.round(100 * v / m.value) : 0
            const d = daysSince(open === 'with_landlords' ? it.sent_at : open === 'not_invoiced' ? it.final_at : it.closed_at)
            const facts = open === 'with_landlords'
              ? [it.status === 'viewed' ? 'opened by the landlord' : it.status === 'partially_approved' ? 'partly approved' : 'not opened yet',
                 d != null && `sent ${d === 0 ? 'today' : `${d}d ago`}`,
                 it.approved ? `${inr(it.approved)} approved` : null,
                 it.undecided ? `${it.undecided} item${it.undecided === 1 ? '' : 's'} undecided` : 'all decided']
              : open === 'not_invoiced'
                ? [d != null && `final ${d === 0 ? 'today' : `${d}d ago`}`, it.setup_closed_at ? 'setup closed' : 'setup not closed', it.draft_invoice ? 'draft invoice started' : 'no invoice yet']
                : [NO_INV[it.reason] || it.reason, d != null && `closed ${d === 0 ? 'today' : `${d}d ago`}`, it.note]
            return (
              <div key={it.pid} style={{ padding: '10px 14px', display: 'grid', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => navigate(`/properties/${encodeURIComponent(it.pid)}`)}
                    style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: C.text, fontFamily: MONO, fontSize: 13.5, fontWeight: 600, textAlign: 'left' }}>
                    <span style={{ color: C.accent }}>{it.pid}</span>{clean(it.name, it.pid) && clean(it.name, it.pid) !== it.pid ? ` · ${clean(it.name, it.pid)}` : ''}
                  </button>
                  <span style={{ fontFamily: MONO, fontSize: 11.5, color: it.who ? C.muted : M.amber }}>{it.who ? first(it.who) : 'no owner'}</span>
                  <span style={{ marginLeft: 'auto', fontFamily: MONO, fontSize: 14, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{inr(v)}</span>
                  <span style={{ fontFamily: MONO, fontSize: 11, color: C.muted, minWidth: 34, textAlign: 'right' }}>{share}%</span>
                </div>
                <span style={{ height: 5, borderRadius: 3, background: C.input, overflow: 'hidden' }}><i style={{ display: 'block', height: '100%', width: `${Math.round(100 * v / max)}%`, background: open === 'closed_no_invoice' ? M.red : M.amber }} /></span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ flex: '1 1 200px', fontFamily: MONO, fontSize: 11.5, color: C.dim }}>{facts.filter(Boolean).join(' · ')}</span>
                  {it.estimate_id && <button type="button" style={link} onClick={() => navigate(`/estimate/${it.estimate_id}`)}>Estimate ›</button>}
                  {open !== 'with_landlords' && it.inspection_id && <button type="button" style={link} onClick={() => navigate(`/invoice/${it.inspection_id}`)}>Invoice ›</button>}
                  <button type="button" style={link} onClick={() => navigate(`/team/load?pid=${encodeURIComponent(it.pid)}`)}>Case ›</button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </Panel>
  )
}

const SEV = { red: M.red, amber: M.amber, grey: C.border }
function Exceptions({ list, navigate }) {
  const [open, setOpen] = useState({})
  const shown = list.filter(e => e.n > 0)
  return (
    <Panel title="Exceptions" meta="things that slipped through">
      {shown.length === 0 ? <Empty>Nothing slipped.</Empty> : (
        <div className="tv-rows">
          {shown.map(e => (
            <div key={e.key}>
              <button type="button" onClick={() => e.items.length && setOpen(o => ({ ...o, [e.key]: !o[e.key] }))} aria-expanded={!!open[e.key]}
                style={{ display: 'flex', gap: 10, alignItems: 'stretch', width: '100%', padding: '10px 14px', background: 'none', border: 'none', textAlign: 'left', cursor: e.items.length ? 'pointer' : 'default', color: C.text }}>
                <span style={{ width: 4, borderRadius: 2, background: SEV[e.sev], flex: 'none' }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ fontWeight: 600, fontSize: 13.5 }}>{e.title}</span>
                  {e.key === 'empty_invoices' && <span style={{ display: 'block', fontFamily: MONO, fontSize: 11.5, color: C.muted }}>opened, never filled — safe to clean up once you decide</span>}
                  {e.key === 'utilities_stale' && <span style={{ display: 'block', fontFamily: MONO, fontSize: 11.5, color: C.muted }}>register the details on each property’s Utilities page</span>}
                </span>
                <span className="n" style={{ fontFamily: MONO, fontWeight: 700, color: SEV[e.sev] === C.border ? C.dim : SEV[e.sev], alignSelf: 'center' }}>{e.n}{e.items.length ? (open[e.key] ? ' ▾' : ' ▸') : ''}</span>
              </button>
              {open[e.key] && (
                <div style={{ padding: '0 14px 10px 28px', display: 'grid', gap: 4 }}>
                  {e.items.slice(0, 12).map((it, i) => (
                    <button key={i} type="button" onClick={() => it.request_id ? navigate(`/explore/${it.request_id}`) : it.pid && navigate(`/properties/${encodeURIComponent(it.pid)}`)}
                      style={{ display: 'flex', gap: 8, flexWrap: 'wrap', background: 'none', border: 'none', padding: '3px 0', textAlign: 'left', cursor: 'pointer', color: C.text, fontSize: 12.5 }}>
                      <span style={{ fontFamily: MONO, color: M.amber }}>{it.pid}</span>
                      <span>{clean(it.name, it.pid)}</span>
                      <span style={{ color: C.dim }}>· {it.line}</span>
                      {it.who && <span style={{ fontFamily: MONO, fontSize: 11, color: C.muted }}>· {first(it.who)}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  )
}
