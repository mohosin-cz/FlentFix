import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import AppHeader from '../components/AppHeader'
import { platform } from '../utils/attendPwa'
import { relTime } from '../components/alerts/useNotifications'
import {
  CATEGORIES, pushState, turnOnPush, turnOffPush, sendTest, currentEndpoint, deviceLabel, resultText,
} from '../utils/staffPush'

// /settings/notifications — phone + desktop notifications for one person.
//   This device   on / off, and a test
//   Your devices  every browser that said yes; remove one you no longer use
//   What to send  a switch per type (the bell still shows everything)
//   Quiet hours   held, then sent when they end (IST)
//   Recent        what happened to each of your last notifications

const MONO = 'var(--font-mono, monospace)'
const SANS = 'var(--font-sans, Poppins, sans-serif)'
const HOURS = Array.from({ length: 24 }, (_, h) => h)
const hourText = (h) => `${((h + 11) % 12) + 1} ${h < 12 ? 'am' : 'pm'}`

const card = { background: 'var(--bg-panel, #1e2028)', border: '1px solid var(--border, #2e3040)', borderRadius: 12, padding: '16px 18px', marginBottom: 14 }
const h2 = { margin: '0 0 4px', fontSize: 15, fontWeight: 600 }
const sub = { margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-dim, #9394a8)', lineHeight: 1.5 }
const btn = (primary) => ({
  minHeight: 40, padding: '0 14px', borderRadius: 9, cursor: 'pointer', fontFamily: MONO, fontSize: 12, fontWeight: 700,
  border: primary ? '1px solid var(--accent, #c8963e)' : '1px solid var(--border, #2e3040)',
  background: primary ? 'var(--accent, #c8963e)' : 'var(--bg-input, #252731)',
  color: primary ? '#16171f' : 'var(--text, #e8e8f0)', WebkitTapHighlightColor: 'transparent',
})

function Switch({ on, onChange, label, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      style={{ width: 46, height: 28, borderRadius: 14, border: 'none', padding: 3, flexShrink: 0, cursor: disabled ? 'default' : 'pointer',
               background: on ? 'var(--green, #6f9a7e)' : 'var(--border, #2e3040)', opacity: disabled ? 0.5 : 1, transition: 'background 150ms' }}>
      <span style={{ display: 'block', width: 22, height: 22, borderRadius: 11, background: '#fff', transform: `translateX(${on ? 18 : 0}px)`, transition: 'transform 150ms' }} />
    </button>
  )
}

function Note({ tone = 'amber', children }) {
  const c = tone === 'red' ? '176,100,91' : tone === 'green' ? '111,154,126' : '200,150,62'
  return (
    <div style={{ padding: '10px 12px', borderRadius: 9, border: `1px solid rgba(${c},0.35)`, background: `rgba(${c},0.09)`, fontSize: 12.5, lineHeight: 1.5, marginTop: 10 }}>
      {children}
    </div>
  )
}

function ThisDevice({ onChanged }) {
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  useEffect(() => { pushState().then(setState) }, [])

  const run = async (fn, okMsg) => {
    setBusy(true); setMsg(null)
    try {
      const r = await fn()
      setState(await pushState())
      if (okMsg) setMsg({ tone: 'green', text: typeof okMsg === 'function' ? okMsg(r) : okMsg })
      onChanged()
    } catch (e) { setMsg({ tone: 'red', text: e.message || String(e) }) }
    setBusy(false)
  }
  const ios = platform() === 'ios'

  return (
    <section style={card}>
      <h2 style={h2}>This device <span style={{ fontFamily: MONO, fontSize: 11.5, color: 'var(--text-muted, #6b6d82)', fontWeight: 400 }}>· {deviceLabel()}</span></h2>
      <p style={sub}>Pulse can alert you here even when it is closed. Switch it on separately on your phone and on your computer.</p>

      {state === null && <div style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)' }}>Checking…</div>}
      {state === 'on' && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 700, color: 'var(--green, #6f9a7e)', marginRight: 'auto' }}>● On for this device</span>
          <button type="button" style={btn(false)} disabled={busy} onClick={() => run(sendTest, (n) => `Test sent to ${n} device${n === 1 ? '' : 's'} — it should arrive within a few seconds.`)}>Send a test</button>
          <button type="button" style={btn(false)} disabled={busy} onClick={() => run(turnOffPush, 'Switched off for this device.')}>Turn off</button>
        </div>
      )}
      {state === 'off' && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-dim, #9394a8)', marginRight: 'auto' }}>○ Off for this device</span>
          <button type="button" style={btn(true)} disabled={busy}
            onClick={() => run(async () => { const r = await turnOnPush(); if (r === 'denied') throw new Error('The browser blocked notifications for Pulse. Allow them in the site settings (the icon left of the address), then try again.'); if (r !== 'on') throw new Error('Notifications were not allowed.'); return r }, 'On. A test notification is on its way.')}>
            {busy ? 'Turning on…' : 'Turn on notifications'}
          </button>
        </div>
      )}
      {state === 'needs-install' && (
        <Note>
          <b>On iPhone, add Pulse to your Home Screen first.</b> In Safari tap <b>Share</b> → <b>Add to Home Screen</b>, open Pulse from the new icon, sign in, and come back here. Apple only allows notifications for Home Screen apps (iOS 16.4 or later).
        </Note>
      )}
      {state === 'denied' && (
        <Note tone="red">
          Notifications are blocked for Pulse in this browser. {ios ? 'Open Settings → Notifications → Pulse and allow them.' : 'Click the icon left of the address bar → Site settings → Notifications → Allow, then reload.'}
        </Note>
      )}
      {state === 'unsupported' && <Note>This browser can't receive notifications. Use Chrome, Edge, Firefox or Safari — or the Pulse app on your phone.</Note>}
      {state === 'no-worker' && <Note>Notifications work on the live site (flent-fix.vercel.app), not in a development build.</Note>}
      {msg && <Note tone={msg.tone}>{msg.text}</Note>}
    </section>
  )
}

export default function NotificationSettings() {
  const [prefs, setPrefs] = useState(null)
  const [devices, setDevices] = useState(null)
  const [mine, setMine] = useState(null)
  const [log, setLog] = useState(null)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState(null)

  const fetchAll = () => Promise.all([
    supabase.rpc('staff_push_prefs_get'),
    supabase.from('staff_push_subs').select('id, label, ua, created_at, last_ok_at, endpoint').order('created_at', { ascending: false }),
    supabase.rpc('staff_push_log', { p_limit: 30 }),
    currentEndpoint(),
  ])
  const apply = useCallback(([p, d, l, ep]) => {
    if (p.error) setErr(p.error.message); else setPrefs(p.data)
    setDevices(d.data || [])
    setLog(l.data || [])
    setMine(ep)
  }, [])
  const load = useCallback(() => fetchAll().then(apply), [apply])
  useEffect(() => {
    let alive = true
    fetchAll().then(r => { if (alive) apply(r) })
    const id = setInterval(() => { if (document.visibilityState === 'visible') supabase.rpc('staff_push_log', { p_limit: 30 }).then(r => { if (alive && r.data) setLog(r.data) }) }, 20000)
    return () => { alive = false; clearInterval(id) }
  }, [apply])

  const save = async (next) => {
    const prev = prefs
    setPrefs(next); setSaving(true); setErr(null)
    const { data, error } = await supabase.rpc('staff_push_prefs_set', {
      p_off_categories: next.off_categories, p_quiet_on: next.quiet_on, p_quiet_start: next.quiet_start, p_quiet_end: next.quiet_end,
    })
    setSaving(false)
    if (error) { setErr(error.message); setPrefs(prev) } else setPrefs(data)
  }
  const removeDevice = async (id) => {
    setDevices(ds => ds.filter(d => d.id !== id))
    const { error } = await supabase.rpc('staff_push_unsubscribe', { p_id: id })
    if (error) { setErr(error.message); load() }
  }

  const off = new Set(prefs?.off_categories || [])
  const select = { minHeight: 36, padding: '0 8px', borderRadius: 8, border: '1px solid var(--border, #2e3040)', background: 'var(--bg-input, #252731)', color: 'var(--text, #e8e8f0)', fontFamily: MONO, fontSize: 12 }

  return (
    <div style={{ minHeight: '100svh', background: 'var(--bg, #16171f)', color: 'var(--text, #e8e8f0)', fontFamily: SANS }}>
      <AppHeader />
      <main style={{ maxWidth: 760, margin: '0 auto', padding: '20px 16px calc(96px + env(safe-area-inset-bottom, 0px))' }}>
        <h1 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 600 }}>Notifications</h1>
        <p style={{ ...sub, marginBottom: 18 }}>Important updates on your phone and computer. Everything still appears in the bell in Pulse; these settings only decide what also pops up on your devices.</p>
        {err && <Note tone="red">{err}</Note>}

        <ThisDevice onChanged={load} />

        <section style={card}>
          <h2 style={h2}>Your devices</h2>
          <p style={sub}>Every browser or phone you switched on. Remove one you no longer use.</p>
          {devices === null && <div style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)' }}>Loading…</div>}
          {devices && devices.length === 0 && <div style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)' }}>None yet — switch on this device above, then do the same on your phone.</div>}
          {devices && devices.map(d => (
            <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0', borderTop: '1px solid var(--border, #2e3040)' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 500 }}>{d.label || deviceLabel(d.ua || '')}{d.endpoint === mine && <span style={{ fontFamily: MONO, fontSize: 10.5, color: 'var(--accent, #c8963e)', marginLeft: 8 }}>THIS DEVICE</span>}</div>
                <div style={{ fontFamily: MONO, fontSize: 11, color: 'var(--text-muted, #6b6d82)', marginTop: 2 }}>
                  added {relTime(d.created_at)}{d.last_ok_at ? ` · last delivered ${relTime(d.last_ok_at)}` : ' · nothing delivered yet'}
                </div>
              </div>
              <button type="button" style={{ ...btn(false), minHeight: 34 }} onClick={() => removeDevice(d.id)}>Remove</button>
            </div>
          ))}
        </section>

        <section style={card}>
          <h2 style={h2}>What to send {saving && <span style={{ fontFamily: MONO, fontSize: 11, color: 'var(--text-muted, #6b6d82)', fontWeight: 400 }}>· saving…</span>}</h2>
          <p style={sub}>You only hear about properties you own or are assigned to (and setups, if you're setup ops). Never about what you did yourself.</p>
          {!prefs && !err && <div style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)' }}>Loading…</div>}
          {prefs && CATEGORIES.map(c => (
            <div key={c.key} style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '11px 0', borderTop: '1px solid var(--border, #2e3040)' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 500 }}>{c.label}</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-dim, #9394a8)', marginTop: 2, lineHeight: 1.45 }}>{c.hint}</div>
              </div>
              <Switch label={c.label} on={!off.has(c.key)} onChange={(v) => {
                const s = new Set(off); v ? s.delete(c.key) : s.add(c.key)
                save({ ...prefs, off_categories: [...s] })
              }} />
            </div>
          ))}
        </section>

        <section style={card}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{ flex: 1 }}>
              <h2 style={h2}>Quiet hours</h2>
              <p style={{ ...sub, margin: 0 }}>Nothing pops up in this window. What came in is sent when it ends. India time.</p>
            </div>
            {prefs && <Switch label="Quiet hours" on={prefs.quiet_on} onChange={(v) => save({ ...prefs, quiet_on: v })} />}
          </div>
          {prefs?.quiet_on && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, flexWrap: 'wrap', fontSize: 13 }}>
              From
              <select aria-label="Quiet hours start" style={select} value={prefs.quiet_start} onChange={e => save({ ...prefs, quiet_start: +e.target.value })}>
                {HOURS.map(h => <option key={h} value={h}>{hourText(h)}</option>)}
              </select>
              to
              <select aria-label="Quiet hours end" style={select} value={prefs.quiet_end} onChange={e => save({ ...prefs, quiet_end: +e.target.value })}>
                {HOURS.map(h => <option key={h} value={h}>{hourText(h)}</option>)}
              </select>
            </div>
          )}
        </section>

        <section style={card}>
          <h2 style={h2}>Recent</h2>
          <p style={sub}>What happened to your latest notifications. Updates arrive within about a minute; several at once on one property come as one.</p>
          {log === null && <div style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)' }}>Loading…</div>}
          {log && log.length === 0 && <div style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)' }}>Nothing yet.</div>}
          {log && log.map(n => {
            const r = n.push_result || ''
            const tone = r.startsWith('sent') ? 'var(--green, #6f9a7e)' : r === 'held for quiet hours' || !r ? 'var(--amber, #c8963e)' : 'var(--text-muted, #6b6d82)'
            return (
              <div key={n.id} style={{ display: 'flex', gap: 10, padding: '9px 0', borderTop: '1px solid var(--border, #2e3040)', alignItems: 'baseline' }}>
                <span style={{ fontFamily: MONO, fontSize: 11, color: 'var(--accent, #c8963e)', width: 58, flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{n.pid || '—'}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 13, lineHeight: 1.4, wordBreak: 'break-word' }}>{n.title}</span>
                  <span style={{ display: 'block', fontFamily: MONO, fontSize: 11, color: tone, marginTop: 2 }}>
                    {resultText(n.push_result, n.push_after)}
                    {r === 'held for quiet hours' && n.push_after ? ` · until ${new Date(n.push_after).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : ''}
                  </span>
                </span>
                <span style={{ fontFamily: MONO, fontSize: 10.5, color: 'var(--text-muted, #6b6d82)', flexShrink: 0 }}>{relTime(n.created_at)}</span>
              </div>
            )
          })}
        </section>
      </main>
    </div>
  )
}
