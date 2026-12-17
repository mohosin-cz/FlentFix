import { useState, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import PixelLogo from '../components/PixelLogo'
import LogoSpinner from '../components/LogoSpinner'
import { mcpAccess, redirectTrust } from '../utils/mcp'

// /oauth/consent — where an app (Claude) sends someone to ask for access to
// Pulse as them. Supabase's OAuth server brings them here with an
// authorization_id; this page shows who is asking and what they would get,
// and sends the answer back.
//
// Approving hands the app an ordinary Pulse sign-in for this person, so the
// page says plainly where it is going. Only @flent.in accounts can approve.

const MONO = 'var(--font-mono, monospace)'
const SANS = 'var(--font-sans, Poppins, sans-serif)'
const C = { text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)', border: 'var(--border, #2e3040)', panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', bg: 'var(--bg, #16171f)', accent: 'var(--accent, #c8963e)', red: '#b0645b', green: '#6f9a7e', amber: '#a8895a' }

function Shell({ children }) {
  return (
    <div style={{ minHeight: '100svh', background: C.bg, color: C.text, fontFamily: SANS, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px 16px' }}>
      <div style={{ width: '100%', maxWidth: 440, background: C.panel, border: `1px solid ${C.border}`, borderRadius: 16, padding: '26px 22px 22px' }}>
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 18 }}><PixelLogo width={110} /></div>
        {children}
      </div>
    </div>
  )
}
const btn = (kind) => ({
  flex: 1, minHeight: 48, borderRadius: 11, cursor: 'pointer', fontFamily: MONO, fontSize: 13.5, fontWeight: 700,
  border: kind === 'primary' ? 'none' : `1px solid ${C.border}`,
  background: kind === 'primary' ? C.accent : C.input, color: kind === 'primary' ? '#16171f' : C.text,
})
const line = { display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 13.5, lineHeight: 1.45 }

export default function OAuthConsent() {
  const { session, loading: authLoading } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const id = params.get('authorization_id') || ''
  const [details, setDetails] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState('')

  // Not signed in: sign in first, then come straight back to this request.
  useEffect(() => {
    if (authLoading || session) return
    const back = `/oauth/consent?authorization_id=${encodeURIComponent(id)}`
    navigate(`/login?next=${encodeURIComponent(back)}`, { replace: true })
  }, [authLoading, session, id, navigate])

  useEffect(() => {
    if (!session || !id) return
    let alive = true
    supabase.auth.oauth.getAuthorizationDetails(id).then(({ data, error }) => {
      if (!alive) return
      if (error) { setErr(error.message || 'This request could not be loaded.'); return }
      // already approved once for this app: nothing to ask, go straight back
      if (data && !('authorization_id' in data) && data.redirect_url) { window.location.href = data.redirect_url; return }
      setDetails(data)
    })
    return () => { alive = false }
  }, [session, id])

  async function decide(approve) {
    setBusy(approve ? 'yes' : 'no'); setErr('')
    const { data, error } = approve
      ? await supabase.auth.oauth.approveAuthorization(id)
      : await supabase.auth.oauth.denyAuthorization(id)
    if (error || !data?.redirect_url) { setBusy(''); setErr(error?.message || 'That did not go through. Start again from the app.'); return }
    window.location.href = data.redirect_url
  }

  if (authLoading || !session) return <LogoSpinner full />

  if (!id) {
    return (
      <Shell>
        <h1 style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 600, textAlign: 'center' }}>Nothing to approve</h1>
        <p style={{ margin: 0, fontSize: 13.5, color: C.dim, textAlign: 'center', lineHeight: 1.5 }}>This page opens when an app such as Claude asks to connect to Pulse. Start from the app, or see how in Pulse settings.</p>
        <button type="button" onClick={() => navigate('/settings/mcp')} style={{ ...btn('primary'), width: '100%', marginTop: 18 }}>Connect Claude to Pulse</button>
      </Shell>
    )
  }
  if (err && !details) {
    return (
      <Shell>
        <h1 style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 600, textAlign: 'center' }}>This request has expired</h1>
        <p style={{ margin: 0, fontSize: 13.5, color: C.dim, textAlign: 'center', lineHeight: 1.5 }}>{err} Go back to the app and connect again.</p>
      </Shell>
    )
  }
  if (!details) return <LogoSpinner full />

  const email = (session.user?.email || '').toLowerCase()
  const access = mcpAccess(email)
  const app = details.client?.name || 'An app'
  const where = redirectTrust(details.redirect_uri)

  return (
    <Shell>
      <h1 style={{ margin: '0 0 6px', fontSize: 19, fontWeight: 600, textAlign: 'center' }}>{app} wants to use Pulse as you</h1>
      <p style={{ margin: '0 0 16px', fontSize: 13, color: C.dim, textAlign: 'center' }}>Signed in as <b style={{ color: C.text }}>{email}</b></p>

      {access === 'none' ? (
        <>
          <div style={{ borderLeft: `3px solid ${C.red}`, background: 'rgba(176,100,91,0.14)', borderRadius: '0 9px 9px 0', padding: '10px 12px', fontSize: 13.5, lineHeight: 1.5 }}>
            Pulse can only be connected with an <b>@flent.in</b> account. This account cannot approve the request.
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
            <button type="button" onClick={() => decide(false)} disabled={!!busy} style={btn()}>{busy ? '…' : 'Close this request'}</button>
          </div>
        </>
      ) : (
        <>
          <div style={{ background: C.input, borderRadius: 12, padding: '14px 14px', display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div style={line}><span aria-hidden="true" style={{ color: C.green }}>✓</span><span><b>Read Pulse</b> — properties, estimates, work orders, spend, vendors, tasks and meetings, as you see them.</span></div>
            {access === 'write'
              ? <div style={line}><span aria-hidden="true" style={{ color: C.amber }}>✎</span><span><b>Make changes in Pulse</b> as you — add, edit and delete records, and run Pulse’s actions. Every change is logged.</span></div>
              : <div style={line}><span aria-hidden="true" style={{ color: C.muted }}>✕</span><span style={{ color: C.dim }}><b>No changes</b> — your connection is read-only. Only the Pulse admin can change things this way.</span></div>}
          </div>

          <div style={{ marginTop: 12, fontSize: 12.5, color: C.dim, lineHeight: 1.5 }}>
            After you allow it, you are sent back to <b style={{ color: where.known || where.local ? C.text : C.red, wordBreak: 'break-all' }}>{where.host}</b>.
          </div>
          {!where.known && !where.local && (
            <div style={{ marginTop: 10, borderLeft: `3px solid ${C.red}`, background: 'rgba(176,100,91,0.14)', borderRadius: '0 9px 9px 0', padding: '9px 12px', fontSize: 12.5, lineHeight: 1.5 }}>
              <b>This is not a Claude address.</b> Only allow it if you started this yourself and know this app. If a link or message brought you here, choose Don’t allow.
            </div>
          )}
          {where.local && (
            <div style={{ marginTop: 10, fontSize: 12, color: C.muted, lineHeight: 1.5 }}>That is an app running on this computer, such as Claude Code. Allow it only if you just started the connection yourself.</div>
          )}

          {err && <div style={{ marginTop: 12, color: C.red, fontSize: 12.5 }}>{err}</div>}
          <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
            <button type="button" onClick={() => decide(false)} disabled={!!busy} style={btn()}>{busy === 'no' ? '…' : 'Don’t allow'}</button>
            <button type="button" onClick={() => decide(true)} disabled={!!busy} style={btn('primary')}>{busy === 'yes' ? 'Connecting…' : 'Allow'}</button>
          </div>
          <p style={{ margin: '14px 0 0', fontSize: 11.5, color: C.muted, textAlign: 'center', lineHeight: 1.5 }}>You can disconnect it any time in Pulse → Settings → Connect Claude.</p>
        </>
      )}
    </Shell>
  )
}
