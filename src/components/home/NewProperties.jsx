import { useState, useEffect, useCallback, Fragment } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'

// Home's "New properties" card, on the admin Team view and on everyone's My
// work. Fed by the Holy Grail live sync (scripts/holy-grail-sync.gs →
// holy-grail-sync edge function → sheet_properties / sheet_property_contacts).

const MONO = "var(--font-nav, 'Urbanist', 'Poppins', sans-serif)"
const C = {
  panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', bg: 'var(--bg, #16171f)', border: 'var(--border, #2e3040)',
  text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)',
  accent: 'var(--accent, #c8963e)', green: 'var(--green, #6f9a7e)', red: 'var(--red, #b0645b)',
}
const SOFT = { green: 'rgba(94,138,110,0.16)' }
const M = { red: '#b0645b', amber: '#a8895a', green: '#6f9a7e' }

const CSS = `
.np table{width:100%;border-collapse:collapse;font-size:13px}
.np th{font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-size:12px;color:var(--text-muted,#6b6d82);text-align:left;font-weight:700;padding:9px 14px;border-bottom:1px solid var(--border,#2e3040);white-space:nowrap}
.np td{padding:10px 14px;border-bottom:1px solid var(--border,#2e3040);white-space:nowrap;vertical-align:middle}
.np tr:last-child td{border-bottom:0}
.np .np-n{font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-variant-numeric:tabular-nums}
.np-rows>*+*{border-top:1px solid var(--border,#2e3040)}
.np-link{font-family:var(--font-nav, Urbanist, Poppins, sans-serif);font-size:12px;font-weight:700;color:var(--accent,#c8963e);text-decoration:none;white-space:nowrap;padding:4px 0}
.np-link:hover{text-decoration:underline}
.np-list{display:none}
.np-icon{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;border:1px solid var(--border,#2e3040);background:transparent;color:var(--text-muted,#6b6d82);cursor:pointer;padding:0}
.np-row{cursor:pointer}.np-row:hover{background:var(--bg-input,#252731)}.np-row:focus-visible{outline:2px solid var(--accent,#c8963e);outline-offset:-2px}
.np-icon:hover{color:var(--accent,#c8963e);border-color:var(--accent,#c8963e)}
.np-q{width:118px;height:30px;padding:0 24px 0 9px;border-radius:8px;background:var(--bg-input,#252731);color:var(--text,#e8e8f0);font-size:12.5px;font-family:inherit;outline:none}
@media (max-width:720px){.np-table{display:none}.np-list{display:block}.np-q{width:132px;height:36px;font-size:16px}.np-icon{width:36px;height:36px}}
/* a narrow column (My work's side column) gets the stacked layout too */
.np{container-type:inline-size}
@container (max-width:620px){.np-table{display:none}.np-list{display:block}}`

function ago(at) {
  if (!at) return '—'
  const m = Math.round((Date.now() - new Date(at).getTime()) / 60000)
  if (m < 2) return 'now'; if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60); if (h < 24) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}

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
// Every date on the card reads the same way: the date, and under it how far
// off it is. Ahead is amber, behind is grey.
function DateStack({ d, empty = 'not set' }) {
  if (!d) return <span style={{ fontSize: 12.5, color: C.muted }}>{empty}</span>
  const r = rel(d), ahead = r.startsWith('in') || r === 'today'
  return (
    <span className="np-n" style={{ display: 'block', lineHeight: 1.35 }}>
      <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: C.text }}>{dShort(d)}</span>
      <span style={{ display: 'block', fontSize: 11, color: ahead ? M.amber : C.muted }}>{r}</span>
    </span>
  )
}

// Setup, from Flent-Stage (new_property_setups.sql): the "setup" stage of the
// PID's setup run. An actual date means setup is complete; a planned date is
// when it's scheduled, and goes amber once it has passed without Stage marking
// it done.
function setupInfo(s) {
  if (!s) return { date: null, status: 'Not in Stage', tone: C.muted, bg: 'transparent' }
  const r = rel(s.setup_date)
  if (s.setup_state === 'actual') return { date: s.setup_date, status: 'Complete', tone: M.green, bg: SOFT.green }
  if (r.endsWith('ago')) return { date: s.setup_date, status: `${r.replace(' ago', '')} late`, tone: M.amber, bg: 'rgba(168,137,90,0.16)' }
  return { date: s.setup_date, status: r === 'today' ? 'Today' : `Planned · ${r}`, tone: C.dim, bg: 'rgba(147,148,168,0.12)' }
}
function SetupStack({ su }) {
  return (
    <span style={{ display: 'grid', gap: 3, justifyItems: 'start', lineHeight: 1.35 }}>
      {su.date && <span className="np-n" style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{dShort(su.date)}</span>}
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 700, color: su.tone, background: su.bg,
        padding: su.date ? '1px 7px' : 0, borderRadius: 999, whiteSpace: 'nowrap' }}>
        {su.date && <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 999, background: su.tone }} />}{su.status}
      </span>
    </span>
  )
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
        <a href={`tel:${num.replace(/[^\d+]/g, '')}`} className="np-link" onClick={e => e.stopPropagation()}>{num}</a>
        {wa && <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className="np-link" style={{ color: M.green }} onClick={e => e.stopPropagation()}>WhatsApp</a>}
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
      ? <a href={r.maps_url} target="_blank" rel="noopener noreferrer" className="np-link" onClick={e => e.stopPropagation()}>Open location ↗</a>
      : (r.maps_url ? <span>{r.maps_url} <span style={{ color: C.muted }}>(no link in the sheet)</span></span> : none)],
    ['Flat', [r.flat_no && `Flat ${r.flat_no}`, r.floor && `floor ${r.floor}`].filter(Boolean).join(' · ') || none],
    ['Owner', r.landlord_name || none],
    ['Point of contact', contact?.poc_name || (contact ? none : pocMissing)],
    ['Phone', contact?.poc_phone ? telLinks(contact.poc_phone) : (contact ? none : pocMissing)],
    ['Email', contact?.poc_email
      ? <a href={`mailto:${contact.poc_email}`} className="np-link" style={{ wordBreak: 'break-all' }} onClick={e => e.stopPropagation()}>{contact.poc_email}</a>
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
        {inPulse ? <Link to={`/properties/${r.pid}`} className="np-link">Open PID {r.pid} in Pulse ›</Link> : `PID ${r.pid} isn't in Pulse yet`}
        {r.units && ` · ${r.units} unit${r.units === '1' ? '' : 's'}`}
      </div>
    </div>
  )
}

export default function NewProperties() {
  const [st, setSt] = useState({ setupMap: new Map(), contactMap: new Map(), contactState: 'waiting', loading: true, error: null, rows: [], inPulse: new Set(), live: null, csv: null, now: 0, today: '' })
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
    const [{ data: props }, contacts, staff, setups] = await Promise.all([
      supabase.from('properties').select('pid').in('pid', rows.map(r => r.pid)).is('deleted_at', null),
      supabase.from('sheet_property_contacts').select('pid, poc_name, poc_phone, poc_email'),
      supabase.rpc('pulse_is_staff'),
      supabase.rpc('new_property_setups', { p_pids: rows.map(r => String(r.pid)) }),
    ])
    const setupMap = new Map((setups.data || []).map(x => [String(x.pid), x]))
    const contactMap = new Map((contacts.data || []).map(c => [String(c.pid), c]))
    // view-only users can't read contacts; an empty table means the sync hasn't brought them yet
    const contactState = staff.data === false ? 'hidden' : contactMap.size ? 'ready' : 'waiting'
    setSt({ setupMap, contactMap, contactState, now: Date.now(), today: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), loading: false, error: null, rows, inPulse: new Set((props || []).map(p => String(p.pid))), live: live.data?.[0] || null, csv: csv.data?.[0] || null })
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
    <div className="np"><style>{CSS}</style>
    <Panel title={<>New properties{!st.loading && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, color: C.dim }}>{upcoming.length} until rent start</span>}{fresh > 0 && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, color: M.green }}>{fresh} this week</span>}</>}
      meta={<span style={{ color: health.tone }}>{health.text}</span>}
      action={st.rows.length > 0 && (searching ? (
        <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') closeSearch() }} placeholder="PID" aria-label="Find a PID in the Holy Grail" inputMode="search"
            className="np-q" style={{ border: `1px solid ${C.accent}` }} />
          <button type="button" onClick={closeSearch} aria-label="Close search" style={{ position: 'absolute', right: 2, background: 'none', border: 'none', color: C.muted, cursor: 'pointer', fontSize: 15, padding: '4px 6px', minHeight: 30 }}>×</button>
        </span>
      ) : (
        <button type="button" className="np-icon" onClick={() => setSearching(true)} aria-label="Find a PID" title="Find a PID">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        </button>
      ))}>
      {st.loading ? <div style={{ height: 120, margin: 14, borderRadius: 8, background: C.border, opacity: 0.3 }} />
        : st.error ? <Empty>{/key_handover_date|rent_start_date|does not exist/i.test(st.error) ? 'This card appears once the holy_grail_live migration is applied.' : `Couldn't load the sheet copy — ${st.error}`}</Empty>
        : st.rows.length === 0 ? <Empty>No properties from the Holy Grail yet.</Empty>
        : <>
          {hits && <div style={{ padding: '8px 14px 0', fontSize: 11.5, color: C.muted }}>{hits.length ? `Searching the whole sheet · ${hits.length}${hits.length === MAX_HITS ? '+' : ''} found` : ''}</div>}
          {shown.length === 0 ? <Empty>{hits ? `No PID or property matches “${q}” in the Holy Grail.` : `No properties added in the last ${RECENT_DAYS} days are waiting on rent start.`}</Empty> : (
            <div className="np-table"><Scroll><table>
              <thead><tr><th style={{ width: 52 }}>PID</th><th>Property</th><th style={{ width: 118 }}>Key handover</th><th style={{ width: 118 }}>Rent start</th><th style={{ width: 128 }}>Setup</th><th style={{ width: 70 }}>Added</th><th style={{ width: 24 }} aria-label="Details" /></tr></thead>
              <tbody>{shown.map(r => {
                const isNew = new Date(r.first_seen_at).getTime() >= week
                const inPulse = st.inPulse.has(String(r.pid))
                const isOpen = open === r.pid
                const su = setupInfo(st.setupMap.get(String(r.pid)))
                return (
                  <Fragment key={r.pid}>
                  <tr className="np-row" tabIndex={0} aria-expanded={isOpen} onClick={() => toggle(r.pid)} onKeyDown={onKey(r.pid)}
                    style={isOpen ? { background: C.input } : undefined}>
                    <td className="np-n">
                      {inPulse
                        ? <Link to={`/properties/${r.pid}`} className="np-link" onClick={e => e.stopPropagation()}>{r.pid}</Link>
                        : <span style={{ fontWeight: 700, color: C.accent }}>{r.pid}</span>}
                    </td>
                    <td style={{ minWidth: 200 }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0, maxWidth: 330 }}>
                        <b style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.property_name || '—'}</b>
                        {isNew && <span style={{ flex: 'none', fontSize: 10, fontWeight: 800, letterSpacing: '0.06em', color: M.green, background: SOFT.green, padding: '1px 6px', borderRadius: 999 }}>NEW</span>}
                      </div>
                      <div style={{ fontSize: 11.5, color: C.muted, overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 330 }} title={subLine(r, inPulse).join(' · ')}>
                        {subLine(r, inPulse).join(' · ')}
                      </div>
                    </td>
                    <td><DateStack d={r.key_handover_date} /></td>
                    <td><DateStack d={r.rent_start_date} /></td>
                    <td title="Setup, from Flent-Stage"><SetupStack su={su} /></td>
                    <td className="np-n" style={{ color: C.muted, fontSize: 11.5 }} title={new Date(r.first_seen_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}>
                      {ago(r.first_seen_at)}
                    </td>
                    <td style={{ paddingLeft: 0, textAlign: 'right' }}>
                      <span aria-hidden="true" style={{ display: 'inline-block', color: C.muted, transition: 'transform .15s', transform: isOpen ? 'rotate(180deg)' : 'none' }}>▾</span>
                    </td>
                  </tr>
                  {isOpen && <tr><td colSpan={7} style={{ padding: 0, whiteSpace: 'normal' }}>
                    <SheetDetails r={r} contact={st.contactMap.get(String(r.pid))} contactState={st.contactState} inPulse={inPulse} />
                  </td></tr>}
                  </Fragment>
                )
              })}</tbody>
            </table></Scroll></div>
          )}
          {/* phones: the dates are the point, so they sit under the name instead of off to the right */}
          {shown.length > 0 && (
            <div className="np-list np-rows">{shown.map(r => {
              const isNew = new Date(r.first_seen_at).getTime() >= week
              const inPulse = st.inPulse.has(String(r.pid))
              const isOpen = open === r.pid
              const su = setupInfo(st.setupMap.get(String(r.pid)))
              return (
                <div key={r.pid}>
                <div role="button" tabIndex={0} aria-expanded={isOpen} onClick={() => toggle(r.pid)} onKeyDown={onKey(r.pid)}
                  style={{ padding: '11px 14px', display: 'grid', gap: 5, cursor: 'pointer', background: isOpen ? C.input : undefined, WebkitTapHighlightColor: 'transparent' }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                    {inPulse
                      ? <Link to={`/properties/${r.pid}`} className="np-link" style={{ padding: 0 }} onClick={e => e.stopPropagation()}>{r.pid}</Link>
                      : <span className="np-n" style={{ fontWeight: 700, color: C.accent, fontSize: 12 }}>{r.pid}</span>}
                    <b style={{ fontWeight: 600, fontSize: 13.5 }}>{r.property_name || '—'}</b>
                    {isNew && <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.06em', color: M.green, background: SOFT.green, padding: '1px 6px', borderRadius: 999 }}>NEW</span>}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
                    {[['Key handover', <DateStack key="k" d={r.key_handover_date} />], ['Rent start', <DateStack key="r" d={r.rent_start_date} />], ['Setup', <SetupStack key="s" su={su} />]].map(([l, v]) => (
                      <div key={l} style={{ background: C.input, borderRadius: 8, padding: '7px 9px', minWidth: 0, minHeight: 56 }}>
                        <div style={{ fontSize: 11, color: C.muted, marginBottom: 2 }}>{l}</div>
                        {v}
                      </div>
                    ))}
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
    </div>
  )
}
