import { useState, useEffect, useCallback } from 'react'
import { pushState, turnOnPush, turnOffPush } from '../../utils/attendPush'
import { platform } from '../../utils/attendPwa'
import { supabase } from '../../lib/supabase'

// Notifications, offered in two places like the install offer: a banner on
// the Time tab a vendor meets once (dismissible), and a permanent row in
// Profile where they can switch it on or off and send themselves a test.

const MONO = 'var(--font-mono, monospace)'
const DISMISS_KEY = 'flent_push_banner_dismissed'

function usePush(token) {
  const [state, setState] = useState(null)   // null while checking
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const refresh = useCallback(() => { pushState().then(setState).catch(() => setState('unsupported')) }, [])
  useEffect(() => { refresh() }, [refresh])

  const run = async (fn) => {
    setBusy(true); setErr('')
    try { setState(await fn(token)) } catch (e) { setErr(e.message || 'Could not change notifications') ; refresh() }
    setBusy(false)
  }
  return { state, busy, err, on: () => run(turnOnPush), off: () => run(turnOffPush) }
}

function deniedHelp() {
  return platform() === 'ios'
    ? 'They are blocked for Flent. Open iPhone Settings → Notifications → Flent and allow them.'
    : 'They are blocked for Flent. Tap the lock or ⓘ next to the address (or long-press the app icon → App info) → Notifications → Allow.'
}

export function PushBanner({ token }) {
  const { state, busy, err, on } = usePush(token)
  const [dismissed, setDismissed] = useState(() => { try { return localStorage.getItem(DISMISS_KEY) === '1' } catch { return false } })
  if (dismissed || state !== 'off') return null
  const dismiss = () => { try { localStorage.setItem(DISMISS_KEY, '1') } catch { /* noop */ } setDismissed(true) }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', background: 'var(--bg-panel, #1e2028)', border: '1px solid rgba(200,150,62,0.30)', borderRadius: 12 }}>
      <span aria-hidden="true" style={{ width: 38, height: 38, flexShrink: 0, borderRadius: 9, background: 'rgba(200,150,62,0.14)', color: 'var(--accent, #c8963e)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <BellIcon />
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 700 }}>Get notified</div>
        <div style={{ fontSize: 11.5, color: 'var(--text-muted, #6b6d82)', lineHeight: 1.45, marginTop: 2 }}>
          New work orders, items sent back, leave decisions and payslips.
        </div>
        {err && <div style={{ fontSize: 11, color: 'var(--red, #b0645b)', marginTop: 4, fontFamily: MONO }}>{err}</div>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
        <button type="button" onClick={on} disabled={busy}
          style={{ minHeight: 34, padding: '0 14px', borderRadius: 8, border: 'none', background: 'var(--accent, #c8963e)', color: '#16171f', fontSize: 12.5, fontWeight: 700, cursor: busy ? 'default' : 'pointer', fontFamily: 'inherit', opacity: busy ? 0.6 : 1 }}>
          {busy ? '…' : 'Turn on'}
        </button>
        <button type="button" onClick={dismiss}
          style={{ background: 'none', border: 'none', color: 'var(--text-muted, #6b6d82)', fontSize: 11, cursor: 'pointer', fontFamily: MONO, padding: 0 }}>
          Not now
        </button>
      </div>
    </div>
  )
}

export function PushRow({ token }) {
  const { state, busy, err, on, off } = usePush(token)
  const [tested, setTested] = useState(false)
  if (state === null || state === 'unsupported') return null

  const sendTest = async () => {
    setTested(true)
    await supabase.rpc('attend_push_test', { p_token: token })
    setTimeout(() => setTested(false), 30000)
  }

  const line = {
    'needs-install': 'Add Flent to your home screen first (see above) — iPhone only allows notifications from the app, not from Safari.',
    denied: deniedHelp(),
    off: 'Off on this phone.',
    on: 'On for this phone.',
  }[state]

  return (
    <div style={{ padding: '12px 14px', background: 'var(--bg-panel, #1e2028)', border: '1px solid var(--border, #2e3040)', borderRadius: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span aria-hidden="true" style={{ color: state === 'on' ? 'var(--green, #6f9a7e)' : 'var(--text-muted, #6b6d82)', display: 'flex' }}><BellIcon /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 700 }}>Notifications</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted, #6b6d82)', lineHeight: 1.45, marginTop: 2 }}>{line}</div>
        </div>
        {(state === 'off' || state === 'on') && (
          <button type="button" onClick={state === 'on' ? off : on} disabled={busy}
            style={{ flexShrink: 0, minHeight: 34, padding: '0 14px', borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: busy ? 'default' : 'pointer', fontFamily: 'inherit', opacity: busy ? 0.6 : 1,
              border: state === 'on' ? '1px solid var(--border, #2e3040)' : 'none',
              background: state === 'on' ? 'var(--bg-input, #252731)' : 'var(--accent, #c8963e)',
              color: state === 'on' ? 'var(--text, #e8e8f0)' : '#16171f' }}>
            {busy ? '…' : state === 'on' ? 'Turn off' : 'Turn on'}
          </button>
        )}
      </div>
      {state === 'on' && (
        <button type="button" onClick={sendTest} disabled={tested}
          style={{ alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, color: tested ? 'var(--text-muted, #6b6d82)' : 'var(--accent, #c8963e)', fontSize: 11.5, cursor: tested ? 'default' : 'pointer', fontFamily: MONO }}>
          {tested ? 'Test sent — it should arrive in a few seconds' : 'Send me a test'}
        </button>
      )}
      {err && <div style={{ fontSize: 11, color: 'var(--red, #b0645b)', fontFamily: MONO }}>{err}</div>}
    </div>
  )
}

function BellIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  )
}
