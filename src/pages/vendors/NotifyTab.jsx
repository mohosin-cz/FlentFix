import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { supabase } from '../../lib/supabase'
import { useIsMobile } from '../../hooks/useIsMobile'
import SearchField from '../../components/vendor/SearchField'
import { M } from '../../utils/leave'
import {
  PRESETS, AUDIENCES, PLACEHOLDERS, LINKS, KIND_LABEL,
  renderFor, outboxState, waNumber, INVITE_TEXT,
} from '../../utils/vendorPush'

// Vendor management → Notifications.
//
// The order is the order of the job: write the message (a preset or your
// own), choose who gets it (a smart audience or by hand), see exactly what
// each person will get, send now or later. Below that, the record of every
// notification that went out — automatic or written here — and the switches
// for the automatic ones. Last, the vendors who have not turned notifications
// on, with a one-tap WhatsApp invite.
//
// Server side: vendor_push.sql (automatic) + vendor_push_admin.sql (this page).

const F = "var(--font-nav, 'Urbanist', 'Poppins', sans-serif)"
const MONO = 'var(--font-mono, monospace)'
const C = { text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)', border: 'var(--border, #2e3040)', panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', bg: 'var(--bg, #16171f)', accent: 'var(--accent, #c8963e)' }

const STATE = {
  delivered:  { label: 'Delivered',   ink: M.green, soft: M.greenSoft },
  scheduled:  { label: 'Scheduled',   ink: M.blue,  soft: M.blueSoft },
  sending:    { label: 'Sending',     ink: M.blue,  soft: M.blueSoft },
  retrying:   { label: 'Retrying',    ink: M.amber, soft: M.amberSoft },
  failed:     { label: 'Failed',      ink: M.red,   soft: M.redSoft },
  no_phone:   { label: 'No phone',    ink: C.muted, soft: 'rgba(107,109,130,0.16)' },
  phone_gone: { label: 'Phone gone',  ink: M.amber, soft: M.amberSoft },
  cancelled:  { label: 'Cancelled',   ink: C.muted, soft: 'rgba(107,109,130,0.16)' },
}

// ── small pieces ───────────────────────────────────────────────────────────
function Panel({ title, meta, right, children, pad = true }) {
  return (
    <section style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 12, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '11px 14px', borderBottom: `1px solid ${C.border}` }}>
        <h2 style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: C.text }}>{title}</h2>
        {meta && <span style={{ fontSize: 12, color: C.muted }}>{meta}</span>}
        {right && <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>{right}</span>}
      </div>
      <div style={{ padding: pad ? 14 : 0 }}>{children}</div>
    </section>
  )
}
function Stat({ label, value, sub, tone }) {
  return (
    <div style={{ flex: '1 1 150px', minWidth: 0, background: C.panel, border: `1px solid ${C.border}`, borderRadius: 12, padding: '11px 13px' }}>
      <div style={{ fontSize: 12, color: C.muted }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.1, marginTop: 3, color: tone || C.text, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: C.dim, marginTop: 2 }}>{sub}</div>}
    </div>
  )
}
function Chip({ ink, soft, children, title }) {
  return <span title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, fontWeight: 600, color: ink, background: soft, borderRadius: 6, padding: '2px 8px', whiteSpace: 'nowrap' }}>{children}</span>
}
function Btn({ tone, children, onClick, disabled, title, small, style }) {
  const t = tone === 'ok' ? { b: `${M.green}88`, bg: M.greenSoft, c: M.green }
    : tone === 'no' ? { b: `${M.red}88`, bg: M.redSoft, c: M.red }
    : tone === 'solid' ? { b: C.accent, bg: C.accent, c: '#16171f' }
    : tone === 'primary' ? { b: 'rgba(200,150,62,0.45)', bg: 'rgba(200,150,62,0.12)', c: C.accent }
    : { b: C.border, bg: C.input, c: C.dim }
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title}
      style={{ minHeight: small ? 32 : 38, padding: small ? '0 10px' : '0 14px', borderRadius: 8, border: `1px solid ${t.b}`, background: t.bg, color: t.c, fontWeight: 600, fontSize: 12.5, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1, whiteSpace: 'nowrap', fontFamily: F, ...style }}>
      {children}
    </button>
  )
}
function Pill({ on, onClick, children, count }) {
  return (
    <button type="button" onClick={onClick}
      style={{ minHeight: 32, padding: '0 11px', borderRadius: 16, border: `1px solid ${on ? C.accent : C.border}`, background: on ? 'rgba(200,150,62,0.14)' : 'transparent', color: on ? C.accent : C.dim, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: F, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {children}{count != null && <span style={{ fontFamily: MONO, fontSize: 11, opacity: 0.8 }}>{count}</span>}
    </button>
  )
}
const inputStyle = { width: '100%', boxSizing: 'border-box', minHeight: 40, padding: '9px 11px', background: C.input, border: `1px solid ${C.border}`, borderRadius: 9, color: C.text, fontSize: 14, fontFamily: F, outline: 'none' }
const label = { fontSize: 11.5, fontWeight: 600, color: C.muted, marginBottom: 5, display: 'block' }

const ago = (t) => {
  if (!t) return '—'
  const s = (Date.now() - new Date(t).getTime()) / 1000
  if (s < 0) {
    const m = -s / 60
    return m < 60 ? `in ${Math.round(m)}m` : new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' })
  }
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' })
}
const timeIST = (t) => (t ? new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '')

// A tiny status line per vendor: what they are doing right now.
function vendorLine(v) {
  const bits = []
  if (v.on_leave) bits.push('on leave')
  else if (v.on_clock) bits.push(`on site${v.site_pid ? ` · PID ${v.site_pid}` : ''}`)
  else if (v.checked_in_at) bits.push(`checked out${v.site_pid ? ` · PID ${v.site_pid}` : ''}`)
  else bits.push('not checked in')
  if (v.wo_pid) bits.push(`WO ${v.wo_pid}${v.wo_overdue ? ' · overdue' : v.wo_due_today ? ' · due today' : ''}`)
  return bits.join(' · ')
}

// A clock for render-time comparisons, refreshed every 30s.
function useNow(ms = 30000) {
  const [n, setN] = useState(() => Date.now())
  useEffect(() => { const i = setInterval(() => setN(Date.now()), ms); return () => clearInterval(i) }, [ms])
  return n
}

// ── page ───────────────────────────────────────────────────────────────────
export default function NotifyTab() {
  const phone = useIsMobile(860)
  const now = useNow()
  const [aud, setAud] = useState(null)            // staff_push_audience rows
  const [audErr, setAudErr] = useState('')
  const [log, setLog] = useState(null)
  const [settings, setSettings] = useState([])

  const loadAud = useCallback(async () => {
    const { data, error } = await supabase.rpc('staff_push_audience')
    if (error) { setAudErr(error.message); setAud([]); return }
    setAudErr(''); setAud(data || [])
  }, [])
  const loadLog = useCallback(async () => {
    const { data } = await supabase.from('vendor_push_outbox')
      .select('id, vendor_id, kind, title, body, url, created_at, send_at, sent_at, cancelled_at, attempts, result, sent_by, batch_id, preset, vendors(full_name)')
      .order('created_at', { ascending: false }).limit(300)
    setLog(data || [])
  }, [])
  const loadSettings = useCallback(async () => {
    const { data } = await supabase.from('vendor_push_settings').select('*').order('kind')
    setSettings(data || [])
  }, [])

  // First load: results land in .then, after the effect has returned.
  useEffect(() => {
    let alive = true
    Promise.resolve().then(() => { if (alive) { loadAud(); loadLog(); loadSettings() } })
    return () => { alive = false }
  }, [loadAud, loadLog, loadSettings])

  // Live: a delivery result lands a second after sending; show it.
  const t = useRef(null)
  useEffect(() => {
    const ch = supabase.channel('vendor-push-log')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vendor_push_outbox' }, () => {
        clearTimeout(t.current); t.current = setTimeout(loadLog, 400)
      })
      .subscribe()
    return () => { clearTimeout(t.current); supabase.removeChannel(ch) }
  }, [loadLog])

  // "Send again" from the log reloads the composer with that message.
  const [draft, setDraft] = useState(null)

  const vendors = aud || []
  const on = vendors.filter(v => v.devices > 0).length
  const today = new Date().toDateString()
  const todays = (log || []).filter(r => new Date(r.created_at).toDateString() === today)
  const week = (log || []).filter(r => now - new Date(r.created_at).getTime() < 7 * 86400e3 && r.kind !== 'test')
  const delivered7 = week.filter(r => outboxState(r) === 'delivered').length
  const reachable7 = week.filter(r => !['no_phone', 'cancelled', 'scheduled'].includes(outboxState(r))).length
  const failed = (log || []).filter(r => ['failed', 'phone_gone'].includes(outboxState(r)) && now - new Date(r.created_at).getTime() < 7 * 86400e3).length

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontFamily: F, maxWidth: 1280, margin: '0 auto' }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Stat label="Notifications on" value={aud ? `${on}/${vendors.length}` : '…'} sub={aud ? (vendors.length - on ? `${vendors.length - on} still to turn on` : 'everyone is on') : ''} tone={aud && on === vendors.length ? M.green : undefined} />
        <Stat label="Sent today" value={log ? todays.filter(r => outboxState(r) === 'delivered').length : '…'} sub={log ? `${todays.length} queued in all` : ''} />
        <Stat label="Delivered · 7 days" value={log ? (reachable7 ? `${Math.round((delivered7 / reachable7) * 100)}%` : '—') : '…'} sub={log ? `${delivered7} of ${reachable7} to phones` : ''} />
        <Stat label="Problems · 7 days" value={log ? failed : '…'} sub="failed or phone gone" tone={failed ? M.red : undefined} />
      </div>

      {audErr && (
        <div style={{ padding: '11px 13px', background: M.redSoft, border: `1px solid ${M.red}55`, borderRadius: 10, color: M.red, fontSize: 12.5, fontFamily: MONO }}>
          Couldn’t load vendors: {audErr}
        </div>
      )}

      {aud
        ? <Composer key={draft?.key || 'new'} vendors={vendors} phone={phone} draft={draft} onSent={() => { loadLog(); loadAud() }} />
        : <Panel title="Send a notification"><Empty>Loading vendors…</Empty></Panel>}

      <div style={{ display: 'grid', gridTemplateColumns: phone ? '1fr' : 'minmax(0,1.6fr) minmax(0,1fr)', gap: 14, alignItems: 'start' }}>
        <LogPanel log={log} reload={loadLog} onSendAgain={(d) => { setDraft({ ...d, key: Date.now() }); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <SettingsPanel settings={settings} reload={loadSettings} />
          <NotOnPanel vendors={vendors} loading={!aud} />
        </div>
      </div>
    </div>
  )
}

// ── compose + audience + preview + send ────────────────────────────────────
// Who an audience rule picks, given the filters beside it.
function ruleIds(vendors, key, skipLeave, trade) {
  const rule = AUDIENCES.find(a => a.key === key)
  if (!rule || key === 'pick') return null
  return new Set(vendors.filter(v => rule.test(v) && (!skipLeave || !v.on_leave || key === 'on_leave') && (!trade || v.trade === trade)).map(v => v.vendor_id))
}

function Composer({ vendors, phone, draft, onSent }) {
  const loading = false
  const now = useNow(15000)
  const [preset, setPreset] = useState(draft?.preset || 'custom')
  const [title, setTitle] = useState(draft?.title || '')
  const [body, setBody] = useState(draft?.body || '')
  const [link, setLink] = useState(draft?.link || 'home')
  const [audKey, setAudKey] = useState(draft?.ids ? 'pick' : 'on')
  const [picked, setPicked] = useState(() => (draft?.ids ? new Set(draft.ids) : ruleIds(vendors, 'on', true, '')))
  const [skipLeave, setSkipLeave] = useState(true)
  const [trade, setTrade] = useState('')
  const [q, setQ] = useState('')
  const [when, setWhen] = useState('now')
  const [at, setAt] = useState('')
  // Confirm is tied to exactly what was on screen when it was asked for —
  // change the message or the people and it asks again.
  const [confirmSig, setConfirmSig] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [result, setResult] = useState(null)
  const bodyRef = useRef(null)
  const lastField = useRef('body')

  const trades = useMemo(() => [...new Set(vendors.map(v => v.trade).filter(Boolean))].sort(), [vendors])

  // The audience rule picks; hand edits on top of it switch to "Pick by hand".
  // Changing the leave or trade filter re-applies the rule (a hand-picked list,
  // including one loaded by "Send again", is left as it is).
  function applyAudience(key, sl = skipLeave, tr = trade) {
    setAudKey(key)
    const ids = ruleIds(vendors, key, sl, tr)
    if (ids) setPicked(ids)
  }
  const changeSkipLeave = (v) => { setSkipLeave(v); if (audKey !== 'pick') applyAudience(audKey, v, trade) }
  const changeTrade = (v) => { setTrade(v); if (audKey !== 'pick') applyAudience(audKey, skipLeave, v) }

  function pickPreset(k) {
    const p = PRESETS.find(x => x.key === k)
    setPreset(k); setTitle(p.title); setBody(p.body); setLink(p.link)
    if (p.audience) applyAudience(p.audience)
    setResult(null); setErr('')
  }

  function insert(token) {
    const isTitle = lastField.current === 'title'
    const el = isTitle ? document.getElementById('np-title') : bodyRef.current
    const val = isTitle ? title : body
    const s = el?.selectionStart ?? val.length, e = el?.selectionEnd ?? val.length
    const next = val.slice(0, s) + token + val.slice(e)
    if (isTitle) setTitle(next); else setBody(next)
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(s + token.length, s + token.length) } })
  }

  const counts = useMemo(() => Object.fromEntries(AUDIENCES.map(a => [a.key, vendors.filter(a.test).length])), [vendors])
  const visible = vendors.filter(v => (!trade || v.trade === trade) &&
    (!q || `${v.full_name} ${v.trade || ''} ${v.team || ''} ${v.wo_pid || ''} ${v.site_pid || ''}`.toLowerCase().includes(q.toLowerCase())))
  const chosen = vendors.filter(v => picked.has(v.vendor_id))

  const rendered = chosen.map(v => ({ v, ...renderFor(v, title, body) }))
  const willSend = rendered.filter(r => !r.skip && r.v.devices > 0)
  const noPhone = rendered.filter(r => !r.skip && r.v.devices === 0)
  const skipped = rendered.filter(r => r.skip)
  const sample = willSend[0] || noPhone[0] || null

  const blank = /<[a-z ]+>/i.exec(`${title} ${body}`)
  const later = when === 'later'
  const atDate = at ? new Date(at) : null
  const badTime = later && (!atDate || atDate.getTime() < now + 60e3)
  const sig = JSON.stringify([title, body, link, later ? at : '', [...picked].sort()])
  const confirming = confirmSig === sig
  const canSend = !busy && title.trim() && body.trim() && chosen.length > 0 && !blank && !badTime && (willSend.length + noPhone.length) > 0

  async function send() {
    if (!confirming) { setConfirmSig(sig); return }
    setBusy(true); setErr(''); setResult(null)
    const { data, error } = await supabase.rpc('staff_push_send', {
      p_vendor_ids: chosen.map(v => v.vendor_id), p_title: title.trim(), p_body: body.trim(),
      p_link: link, p_preset: preset === 'custom' ? null : preset,
      p_send_at: later ? atDate.toISOString() : null,
    })
    setBusy(false); setConfirmSig('')
    if (error) { setErr(error.message); return }
    const by = (k) => (data || []).filter(r => r.outcome === k).length
    setResult({ queued: by('queued'), scheduled: by('scheduled'), noPhone: by('no device'), skipped: (data || []).filter(r => r.outcome.startsWith('skipped')).length, at: later ? atDate : null })
    onSent()
  }

  // quick times for "later"
  const quick = (h, m = 0, dayOffset = 0) => {
    const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0)
    if (dayOffset === 0 && d.getTime() < Date.now() + 120e3) d.setDate(d.getDate() + 1)
    const pad = (n) => String(n).padStart(2, '0')
    setAt(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`)
  }

  const groups = [...new Set(PRESETS.map(p => p.group))]

  return (
    <Panel title="Send a notification" meta="to one vendor, a group, or everyone" pad={false}>
      <div style={{ display: 'grid', gridTemplateColumns: phone ? '1fr' : 'minmax(0,1fr) minmax(0,1fr)' }}>
        {/* ── message ── */}
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12, borderRight: phone ? 'none' : `1px solid ${C.border}`, borderBottom: phone ? `1px solid ${C.border}` : 'none', minWidth: 0 }}>
          <div>
            <span style={label}>Start from</span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {groups.map(g => (
                <div key={g} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: 10.5, color: C.muted, fontFamily: MONO, width: 74, flexShrink: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{g}</span>
                  {PRESETS.filter(p => p.group === g).map(p => (
                    <Pill key={p.key} on={preset === p.key} onClick={() => pickPreset(p.key)}>{p.label}</Pill>
                  ))}
                </div>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="np-title" style={label}>Title <span style={{ fontFamily: MONO, fontWeight: 400 }}>{title.length}/80</span></label>
            <input id="np-title" value={title} maxLength={80} onChange={e => setTitle(e.target.value)} onFocus={() => { lastField.current = 'title' }}
              placeholder="e.g. Are you at PID {pid}?" style={inputStyle} />
          </div>
          <div>
            <label htmlFor="np-body" style={label}>Message <span style={{ fontFamily: MONO, fontWeight: 400 }}>{body.length}/400</span></label>
            <textarea id="np-body" ref={bodyRef} value={body} maxLength={400} rows={3} onChange={e => setBody(e.target.value)} onFocus={() => { lastField.current = 'body' }}
              placeholder="What do you want them to know or do?" style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.5 }} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 7, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: C.muted }}>Insert:</span>
              {PLACEHOLDERS.map(p => (
                <button key={p.key} type="button" title={p.hint} onClick={() => insert(p.key)}
                  style={{ minHeight: 28, padding: '0 9px', borderRadius: 6, border: `1px dashed ${C.border}`, background: 'transparent', color: C.dim, fontSize: 11.5, fontFamily: MONO, cursor: 'pointer' }}>
                  {p.label}
                </button>
              ))}
            </div>
            {blank && <div style={{ fontSize: 12, color: M.amber, marginTop: 6 }}>Fill in <b>{blank[0]}</b> before sending.</div>}
          </div>

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 180px' }}>
              <span style={label}>Tapping it opens</span>
              <select value={link} onChange={e => setLink(e.target.value)} style={inputStyle}>
                {LINKS.map(l => <option key={l.key} value={l.key}>{l.label}</option>)}
              </select>
            </div>
            <div style={{ flex: '1 1 200px' }}>
              <span style={label}>When</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <Pill on={!later} onClick={() => setWhen('now')}>Now</Pill>
                <Pill on={later} onClick={() => { setWhen('later'); if (!at) quick(9) }}>Later</Pill>
              </div>
            </div>
          </div>
          {later && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <input type="datetime-local" value={at} onChange={e => setAt(e.target.value)} style={{ ...inputStyle, width: 'auto', flex: '1 1 200px' }} />
              <Btn small onClick={() => quick(9, 0, 1)}>Tomorrow 9 AM</Btn>
              <Btn small onClick={() => quick(18)}>6 PM</Btn>
              <Btn small onClick={() => { const d = new Date(Date.now() + 3600e3); quick(d.getHours(), d.getMinutes()) }}>In 1 hour</Btn>
              {badTime && <div style={{ width: '100%', fontSize: 12, color: M.amber }}>Pick a time at least a minute from now.</div>}
              <div style={{ width: '100%', fontSize: 11.5, color: C.muted }}>PIDs and names are filled in now, from each vendor’s state at the moment you schedule it.</div>
            </div>
          )}
        </div>

        {/* ── who ── */}
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          <span style={{ ...label, marginBottom: 0 }}>Who gets it</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {AUDIENCES.map(a => (
              <Pill key={a.key} on={audKey === a.key} onClick={() => applyAudience(a.key)} count={a.key === 'pick' ? null : counts[a.key]}>{a.label}</Pill>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <SearchField value={q} onChange={setQ} placeholder="Find a vendor, trade or PID" count={visible.length} total={vendors.length} style={{ flex: '1 1 200px', height: 38 }} />
            {trades.length > 1 && (
              <select value={trade} onChange={e => changeTrade(e.target.value)} style={{ ...inputStyle, width: 'auto', minHeight: 38 }}>
                <option value="">All trades</option>
                {trades.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            )}
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: C.dim, cursor: 'pointer' }}>
              <input type="checkbox" checked={skipLeave} onChange={e => changeSkipLeave(e.target.checked)} /> Leave out people on leave
            </label>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: C.muted }}>
            <span><b style={{ color: C.text }}>{chosen.length}</b> picked</span>
            <button type="button" onClick={() => { setAudKey('pick'); setPicked(new Set([...picked, ...visible.map(v => v.vendor_id)])) }} style={linkBtn}>Add all shown</button>
            <button type="button" onClick={() => { setAudKey('pick'); setPicked(new Set()) }} style={linkBtn}>Clear</button>
          </div>
          <div style={{ border: `1px solid ${C.border}`, borderRadius: 10, maxHeight: phone ? 300 : 340, overflowY: 'auto' }}>
            {loading ? <Empty>Loading vendors…</Empty>
              : visible.length === 0 ? <Empty>No vendor matches.</Empty>
              : visible.map(v => {
                const sel = picked.has(v.vendor_id)
                return (
                  <label key={v.vendor_id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 11px', borderBottom: `1px solid ${C.border}`, cursor: 'pointer', background: sel ? 'rgba(200,150,62,0.06)' : 'transparent' }}>
                    <input type="checkbox" checked={sel} onChange={() => {
                      setAudKey('pick')
                      const n = new Set(picked); sel ? n.delete(v.vendor_id) : n.add(v.vendor_id); setPicked(n)
                    }} style={{ width: 17, height: 17, flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 600, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {v.full_name}{v.trade && <span style={{ fontWeight: 400, color: C.muted }}> · {v.trade}</span>}
                      </div>
                      <div style={{ fontSize: 11.5, color: C.muted, fontFamily: MONO, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{vendorLine(v)}</div>
                    </div>
                    {v.devices > 0
                      ? <Chip ink={M.green} soft={M.greenSoft} title={v.last_ok_at ? `Last delivered ${ago(v.last_ok_at)}` : 'Registered'}>🔔 on</Chip>
                      : <Chip ink={C.muted} soft="rgba(107,109,130,0.16)" title="Hasn’t turned notifications on">off</Chip>}
                  </label>
                )
              })}
          </div>
        </div>
      </div>

      {/* ── preview + send ── */}
      <div style={{ borderTop: `1px solid ${C.border}`, padding: 14, display: 'grid', gridTemplateColumns: phone ? '1fr' : 'minmax(0,1fr) minmax(0,1fr)', gap: 14, alignItems: 'start' }}>
        <div style={{ minWidth: 0 }}>
          <span style={label}>Preview{sample ? ` — as ${sample.v.full_name} will see it` : ''}</span>
          <PhonePreview title={sample?.title ?? title} body={sample?.body ?? body} />
          {rendered.length > 1 && willSend.length > 1 && (
            <details style={{ marginTop: 8 }}>
              <summary style={{ fontSize: 12, color: C.dim, cursor: 'pointer' }}>See all {willSend.length} messages</summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8, maxHeight: 240, overflowY: 'auto' }}>
                {willSend.map(r => (
                  <div key={r.v.vendor_id} style={{ fontSize: 12, color: C.dim, lineHeight: 1.45 }}>
                    <b style={{ color: C.text }}>{r.v.full_name}:</b> {r.title} — {r.body}
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Chip ink={M.green} soft={M.greenSoft}>{willSend.length} will get it</Chip>
            {noPhone.length > 0 && <Chip ink={C.muted} soft="rgba(107,109,130,0.16)" title={noPhone.map(r => r.v.full_name).join(', ')}>{noPhone.length} no phone yet</Chip>}
            {skipped.length > 0 && <Chip ink={M.amber} soft={M.amberSoft} title={skipped.map(r => `${r.v.full_name}: ${r.skip}`).join('\n')}>{skipped.length} skipped</Chip>}
          </div>
          {skipped.length > 0 && (
            <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.5 }}>
              Skipped because the message needs a PID they don’t have: {skipped.slice(0, 4).map(r => r.v.full_name).join(', ')}{skipped.length > 4 ? ` +${skipped.length - 4}` : ''}.
            </div>
          )}
          {noPhone.length > 0 && willSend.length === 0 && (
            <div style={{ fontSize: 12, color: M.amber, lineHeight: 1.5 }}>None of them has notifications on — it will be logged but reach nobody. Invite them from “Not on yet” below.</div>
          )}
          {err && <div style={{ fontSize: 12.5, color: M.red, fontFamily: MONO }}>{err}</div>}
          {result && (
            <div style={{ padding: '10px 12px', borderRadius: 9, background: M.greenSoft, color: M.green, fontSize: 12.5, lineHeight: 1.5 }}>
              {result.at
                ? <>Scheduled for <b>{result.at.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' })}</b> to {result.scheduled} vendor{result.scheduled === 1 ? '' : 's'}.</>
                : <>Sent to <b>{result.queued}</b> vendor{result.queued === 1 ? '' : 's'}. Delivery shows in the log below.</>}
              {result.noPhone > 0 && <> {result.noPhone} without a phone.</>}
              {result.skipped > 0 && <> {result.skipped} skipped.</>}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Btn tone="solid" onClick={send} disabled={!canSend} style={{ flex: '1 1 auto', minHeight: 44, fontSize: 14 }}>
              {busy ? 'Sending…'
                : confirming ? `Confirm — ${later ? 'schedule for' : 'send to'} ${willSend.length + noPhone.length} vendor${willSend.length + noPhone.length === 1 ? '' : 's'}`
                : later ? 'Schedule' : `Send${chosen.length ? ` to ${willSend.length + noPhone.length}` : ''}`}
            </Btn>
            {confirming && <Btn onClick={() => setConfirmSig('')} style={{ minHeight: 44 }}>Cancel</Btn>}
          </div>
        </div>
      </div>
    </Panel>
  )
}
const linkBtn = { background: 'none', border: 'none', padding: 0, color: 'var(--accent, #c8963e)', fontSize: 12, cursor: 'pointer', fontFamily: F }

function Empty({ children }) {
  return <div style={{ padding: '22px 14px', textAlign: 'center', fontSize: 12.5, color: C.muted }}>{children}</div>
}

// Roughly how it lands on a lock screen.
function PhonePreview({ title, body }) {
  return (
    <div style={{ background: 'linear-gradient(160deg, #2a2d3a, #1b1d26)', borderRadius: 16, padding: 12, maxWidth: 380 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: 'rgba(255,255,255,0.09)', borderRadius: 12, padding: '10px 12px' }}>
        <img src="/icon-192.png" alt="" width={30} height={30} style={{ borderRadius: 7, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.6)' }}>Flent</span>
            <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)' }}>now</span>
          </div>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: '#fff', marginTop: 1, wordBreak: 'break-word' }}>{title || 'Title'}</div>
          <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.82)', lineHeight: 1.4, marginTop: 2, wordBreak: 'break-word' }}>{body || 'Your message'}</div>
        </div>
      </div>
    </div>
  )
}

// ── log ────────────────────────────────────────────────────────────────────
function LogPanel({ log, reload, onSendAgain }) {
  const [kind, setKind] = useState('all')
  const [state, setState] = useState('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(null)
  const [busy, setBusy] = useState('')

  // A custom send to twelve people is one thing a person did: one row,
  // opening to the twelve. Automatic ones are one row each.
  const items = useMemo(() => {
    const out = []; const byBatch = new Map()
    for (const r of log || []) {
      if (r.batch_id) {
        if (!byBatch.has(r.batch_id)) { const it = { id: r.batch_id, batch: true, rows: [] }; byBatch.set(r.batch_id, it); out.push(it) }
        byBatch.get(r.batch_id).rows.push(r)
      } else out.push({ id: r.id, batch: false, rows: [r] })
    }
    return out
  }, [log])

  const filtered = items.filter(it => {
    const r0 = it.rows[0]
    if (kind === 'auto' && (r0.kind === 'custom' || r0.kind === 'test')) return false
    if (kind === 'custom' && r0.kind !== 'custom') return false
    if (state !== 'all' && !it.rows.some(r => {
      const s = outboxState(r)
      return state === 'problem' ? ['failed', 'phone_gone', 'retrying'].includes(s) : s === state
    })) return false
    if (q) {
      const hay = `${r0.title} ${r0.body} ${it.rows.map(r => r.vendors?.full_name || '').join(' ')} ${r0.sent_by || ''}`.toLowerCase()
      if (!hay.includes(q.toLowerCase())) return false
    }
    return true
  })

  async function cancel(it) {
    setBusy(it.id)
    await supabase.rpc('staff_push_cancel', it.batch ? { p_batch: it.id } : { p_id: it.id })
    setBusy(''); reload()
  }
  async function retry(r) {
    setBusy(r.id)
    await supabase.rpc('staff_push_retry', { p_id: r.id })
    setBusy(''); reload()
  }

  return (
    <Panel title="Sent" meta={log ? `last ${log.length}` : ''} pad={false}>
      <div style={{ padding: '10px 14px', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', borderBottom: `1px solid ${C.border}` }}>
        <SearchField value={q} onChange={setQ} placeholder="Search message or vendor" count={filtered.length} total={items.length} style={{ flex: '1 1 200px', height: 38 }} />
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[['all', 'All'], ['custom', 'Sent by staff'], ['auto', 'Automatic']].map(([k, l]) => <Pill key={k} on={kind === k} onClick={() => setKind(k)}>{l}</Pill>)}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[['all', 'Any result'], ['delivered', 'Delivered'], ['scheduled', 'Scheduled'], ['no_phone', 'No phone'], ['problem', 'Problems']].map(([k, l]) => <Pill key={k} on={state === k} onClick={() => setState(k)}>{l}</Pill>)}
        </div>
      </div>
      {log == null ? <Empty>Loading…</Empty>
        : filtered.length === 0 ? <Empty>{items.length ? 'Nothing matches these filters.' : 'Nothing sent yet. Notifications you send — and the automatic ones — show up here.'}</Empty>
        : (
          <div style={{ maxHeight: 620, overflowY: 'auto' }}>
            {filtered.slice(0, 150).map(it => {
              const r0 = it.rows[0]
              const states = it.rows.map(outboxState)
              const n = (s) => states.filter(x => x === s).length
              const isOpen = open === it.id
              const pending = states.some(s => s === 'scheduled' || s === 'sending' || s === 'retrying')
              return (
                <div key={it.id} style={{ borderBottom: `1px solid ${C.border}` }}>
                  <button type="button" onClick={() => setOpen(isOpen ? null : it.id)}
                    style={{ width: '100%', textAlign: 'left', display: 'flex', gap: 10, padding: '11px 14px', background: 'none', border: 'none', cursor: 'pointer', color: C.text, fontFamily: F }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13.5, fontWeight: 600 }}>{r0.title}</span>
                        <Chip ink={C.dim} soft="rgba(107,109,130,0.14)">{KIND_LABEL[r0.kind] || r0.kind}</Chip>
                      </div>
                      <div style={{ fontSize: 12.5, color: C.dim, marginTop: 2, lineHeight: 1.45, overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: isOpen ? 'unset' : 2, WebkitBoxOrient: 'vertical' }}>{r0.body}</div>
                      <div style={{ fontSize: 11.5, color: C.muted, marginTop: 4, fontFamily: MONO }}>
                        {it.batch ? `${it.rows.length} vendor${it.rows.length === 1 ? '' : 's'}` : (r0.vendors?.full_name || 'vendor')}
                        {' · '}{states[0] === 'scheduled' ? `for ${ago(r0.send_at)}` : ago(r0.created_at)}
                        {r0.sent_by ? ` · by ${r0.sent_by.split('@')[0]}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end', flexShrink: 0 }}>
                      {Object.keys(STATE).filter(s => n(s)).map(s => (
                        <Chip key={s} ink={STATE[s].ink} soft={STATE[s].soft}>{it.batch ? `${n(s)} ` : ''}{STATE[s].label}</Chip>
                      ))}
                    </div>
                  </button>
                  {isOpen && (
                    <div style={{ padding: '0 14px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {it.batch && (
                        <div style={{ border: `1px solid ${C.border}`, borderRadius: 9 }}>
                          {it.rows.map(r => {
                            const s = outboxState(r)
                            return (
                              <div key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '7px 10px', borderBottom: `1px solid ${C.border}`, fontSize: 12.5 }}>
                                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.vendors?.full_name || '—'}</span>
                                {r.sent_at && s === 'delivered' && <span style={{ fontSize: 11, color: C.muted, fontFamily: MONO }}>{timeIST(r.sent_at)}</span>}
                                <Chip ink={STATE[s].ink} soft={STATE[s].soft} title={r.result || ''}>{STATE[s].label}</Chip>
                                {['failed', 'phone_gone'].includes(s) && <Btn small onClick={() => retry(r)} disabled={busy === r.id}>Retry</Btn>}
                              </div>
                            )
                          })}
                        </div>
                      )}
                      {!it.batch && r0.result && <div style={{ fontSize: 11.5, color: C.muted, fontFamily: MONO }}>Result: {r0.result}{r0.sent_at ? ` · ${timeIST(r0.sent_at)}` : ''}</div>}
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {pending && <Btn small tone="no" onClick={() => cancel(it)} disabled={busy === it.id}>{it.batch ? 'Cancel what hasn’t gone' : 'Cancel'}</Btn>}
                        {!it.batch && ['failed', 'phone_gone'].includes(states[0]) && <Btn small onClick={() => retry(r0)} disabled={busy === r0.id}>Retry</Btn>}
                        <Btn small tone="primary" onClick={() => onSendAgain({
                          title: r0.title, body: r0.body, preset: r0.preset || 'custom',
                          link: /tab=wo/.test(r0.url) ? 'wo' : /tab=leave/.test(r0.url) ? 'leave' : /tab=payroll/.test(r0.url) ? 'payroll' : 'home',
                          ids: [...new Set(it.rows.map(r => r.vendor_id))],
                        })}>Send again</Btn>
                        {it.batch && states.some(s => s !== 'delivered') && (
                          <Btn small onClick={() => onSendAgain({
                            title: r0.title, body: r0.body, preset: r0.preset || 'custom',
                            link: /tab=wo/.test(r0.url) ? 'wo' : 'home',
                            ids: it.rows.filter(r => outboxState(r) !== 'delivered').map(r => r.vendor_id),
                          })}>Send to the ones it missed</Btn>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
    </Panel>
  )
}

// ── automatic switches ─────────────────────────────────────────────────────
const AUTO_HELP = {
  wo_assigned: 'When a work order is issued or reassigned to them.',
  wo_sent_back: 'When an item they marked done is sent back.',
  leave_decided: 'When their leave is approved or declined.',
  payslip_ready: 'When a month’s payslip becomes visible to them.',
  expense_decided: 'When a bill or claim they filed is approved or rejected.',
  expense_paid: 'When an approved claim is paid out.',
  budget_topup: 'When they are given a budget, or it is topped back up.',
}
function SettingsPanel({ settings, reload }) {
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  async function toggle(s) {
    setBusy(s.kind); setErr('')
    const { data: u } = await supabase.auth.getUser()
    const { error } = await supabase.from('vendor_push_settings')
      .update({ enabled: !s.enabled, updated_by: u?.user?.email || null, updated_at: new Date().toISOString() }).eq('kind', s.kind)
    setBusy('')
    if (error) setErr(error.message)
    reload()
  }
  return (
    <Panel title="Automatic notifications" meta="sent by Pulse on its own">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {settings.length === 0 && <div style={{ fontSize: 12.5, color: C.muted }}>Loading…</div>}
        {settings.map(s => (
          <div key={s.kind} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: s.enabled ? C.text : C.muted }}>{KIND_LABEL[s.kind]}</div>
              <div style={{ fontSize: 11.5, color: C.muted, lineHeight: 1.4 }}>
                {AUTO_HELP[s.kind]}{!s.enabled && s.updated_by ? ` Paused by ${s.updated_by.split('@')[0]}.` : ''}
              </div>
            </div>
            <button type="button" role="switch" aria-checked={s.enabled} aria-label={KIND_LABEL[s.kind]} onClick={() => toggle(s)} disabled={busy === s.kind}
              style={{ width: 46, height: 26, borderRadius: 13, border: 'none', padding: 3, background: s.enabled ? M.green : C.input, cursor: 'pointer', flexShrink: 0, display: 'flex', justifyContent: s.enabled ? 'flex-end' : 'flex-start', transition: 'background .15s', opacity: busy === s.kind ? 0.6 : 1, outline: `1px solid ${C.border}` }}>
              <span style={{ width: 20, height: 20, borderRadius: 10, background: '#fff' }} />
            </button>
          </div>
        ))}
        {err && <div style={{ fontSize: 12, color: M.red, fontFamily: MONO }}>{err}</div>}
      </div>
    </Panel>
  )
}

// ── who still needs to turn it on ──────────────────────────────────────────
function NotOnPanel({ vendors, loading }) {
  const off = vendors.filter(v => v.devices === 0)
  const [copied, setCopied] = useState('')
  const copy = async (k, text) => {
    try { await navigator.clipboard.writeText(text); setCopied(k); setTimeout(() => setCopied(''), 1800) } catch { /* noop */ }
  }
  return (
    <Panel title="Not on yet" meta={loading ? '' : `${off.length} of ${vendors.length}`}
      right={off.length > 1 && <Btn small onClick={() => copy('all', INVITE_TEXT('there').replace('Hi there,', 'Hi all,'))}>{copied === 'all' ? 'Copied ✓' : 'Copy group message'}</Btn>}
      pad={false}>
      {loading ? <Empty>Loading…</Empty>
        : off.length === 0 ? <Empty>Everyone has notifications on. 🎉</Empty>
        : (
          <div style={{ maxHeight: 360, overflowY: 'auto' }}>
            {off.map(v => {
              const wa = waNumber(v.phone)
              return (
                <div key={v.vendor_id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '9px 14px', borderBottom: `1px solid ${C.border}` }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.full_name}</div>
                    <div style={{ fontSize: 11.5, color: C.muted, fontFamily: MONO }}>{v.phone || 'no phone number'}{v.trade ? ` · ${v.trade}` : ''}</div>
                  </div>
                  {wa && (
                    <a href={`https://wa.me/${wa}?text=${encodeURIComponent(INVITE_TEXT(v.full_name))}`} target="_blank" rel="noopener noreferrer"
                      style={{ minHeight: 32, padding: '0 10px', display: 'inline-flex', alignItems: 'center', borderRadius: 8, border: `1px solid ${M.green}88`, background: M.greenSoft, color: M.green, fontSize: 12, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap' }}>
                      WhatsApp
                    </a>
                  )}
                  <Btn small onClick={() => copy(v.vendor_id, INVITE_TEXT(v.full_name))}>{copied === v.vendor_id ? 'Copied ✓' : 'Copy'}</Btn>
                </div>
              )
            })}
          </div>
        )}
    </Panel>
  )
}
