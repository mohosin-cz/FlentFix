import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import AppHeader from '../components/AppHeader'
import { MCP_URL, mcpAccess } from '../utils/mcp'

// /settings/mcp — connect Claude to Pulse.
//   The address    one URL, the same for everyone
//   Your access    read, or read and write
//   How            Claude (web / desktop) and Claude Code
//   Connected apps what you have allowed, with a way to disconnect
//   Activity       what was asked for through the connector (yours; the admin sees everyone's)

const MONO = 'var(--font-mono, monospace)'
const SANS = 'var(--font-sans, Poppins, sans-serif)'
const C = { text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)', border: 'var(--border, #2e3040)', panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', accent: 'var(--accent, #c8963e)', red: '#b0645b', green: '#6f9a7e', amber: '#a8895a' }
const card = { background: C.panel, border: `1px solid ${C.border}`, borderRadius: 12, padding: '16px 18px', marginBottom: 14 }
const h2 = { margin: '0 0 4px', fontSize: 15, fontWeight: 600 }
const sub = { margin: '0 0 12px', fontSize: 12.5, color: C.dim, lineHeight: 1.5 }
const btn = (primary) => ({
  minHeight: 40, padding: '0 14px', borderRadius: 9, cursor: 'pointer', fontFamily: MONO, fontSize: 12, fontWeight: 700, flexShrink: 0,
  border: `1px solid ${primary ? C.accent : C.border}`, background: primary ? C.accent : C.input, color: primary ? '#16171f' : C.text,
})

function CopyRow({ value, label }) {
  const [done, setDone] = useState(false)
  async function copy() {
    try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1600) } catch { /* the text is selectable */ }
  }
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'stretch', flexWrap: 'wrap' }}>
      <code aria-label={label} style={{ flex: '1 1 240px', minWidth: 0, padding: '10px 12px', background: C.input, border: `1px solid ${C.border}`, borderRadius: 9, fontFamily: MONO, fontSize: 12, wordBreak: 'break-all', userSelect: 'all', lineHeight: 1.5 }}>{value}</code>
      <button type="button" onClick={copy} style={btn(false)}>{done ? 'Copied' : 'Copy'}</button>
    </div>
  )
}

const when = (ts) => new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const READ_TOOLS = [
  ['Overview', 'where every property stands, what needs attention, tasks, meetings, vendors'],
  ['Search', 'find a property, vendor, task or person by name, PID or phone'],
  ['Property', 'everything about one home: journey, estimate, work orders, spend, utilities, notes'],
  ['Tables', 'read any Pulse table with filters, and call Pulse’s own read functions'],
  ['Files', 'open inspection photos and property bills'],
]
const WRITE_TOOLS = [
  ['Actions', 'run Pulse’s own actions (mark a milestone, verify a claim, top up a budget …)'],
  ['Records', 'add, change and delete rows, with a limit on how many one call may touch'],
  ['SQL', 'ask any read-only question of the database'],
]

export default function McpSettings() {
  const { session } = useAuth()
  const email = (session?.user?.email || '').toLowerCase()
  const access = mcpAccess(email)
  const [grants, setGrants] = useState(null)
  const [grantErr, setGrantErr] = useState('')
  const [log, setLog] = useState(null)
  const [onlyWrites, setOnlyWrites] = useState(false)
  const [busy, setBusy] = useState('')

  const fetchAll = useCallback(async () => {
    const [g, a] = await Promise.all([
      supabase.auth.oauth.listGrants(),
      supabase.from('mcp_audit').select('id, at, email, tool, target, write, ok, rows, error').order('id', { ascending: false }).limit(80),
    ])
    return { g, a }
  }, [])
  const apply = useCallback(({ g, a }) => {
    if (g.error) { setGrants([]); setGrantErr(/disabled|not found|404/i.test(g.error.message || '') ? 'off' : g.error.message) } else { setGrants(g.data || []); setGrantErr('') }
    setLog(a.error ? [] : (a.data || []))
  }, [])
  useEffect(() => { let alive = true; fetchAll().then(r => { if (alive) apply(r) }); return () => { alive = false } }, [fetchAll, apply])

  async function revoke(clientId) {
    setBusy(clientId)
    await supabase.auth.oauth.revokeGrant({ clientId })
    setBusy('')
    fetchAll().then(apply)
  }

  const shown = (log || []).filter(r => !onlyWrites || r.write)
  const everyone = access === 'write'

  return (
    <div style={{ minHeight: '100svh', background: 'var(--bg, #16171f)', color: C.text, fontFamily: SANS }}>
      <AppHeader />
      <main style={{ maxWidth: 760, margin: '0 auto', padding: '20px 16px calc(96px + env(safe-area-inset-bottom, 0px))' }}>
        <h1 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 600 }}>Connect Claude</h1>
        <p style={{ ...sub, marginBottom: 18 }}>Ask Claude about Pulse in plain words — “where is PID 247 stuck?”, “what did we spend on plumbing last month?” — and it reads the answer from Pulse as you.</p>

        <section style={card}>
          <h2 style={h2}>Your access</h2>
          {access === 'none' ? (
            <p style={{ ...sub, margin: 0, color: C.red }}>The connector is only for @flent.in accounts. You are signed in as {email || 'no one'}.</p>
          ) : (
            <>
              <p style={sub}>
                <b style={{ color: access === 'write' ? C.amber : C.green }}>{access === 'write' ? 'Read and write' : 'Read only'}</b> · {email}.{' '}
                {access === 'write' ? 'Claude can read everything you can and make changes as you. Every change is logged below.' : 'Claude can read what you can see in Pulse. It cannot change anything; only the Pulse admin can make changes this way.'}
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {[...READ_TOOLS, ...(access === 'write' ? WRITE_TOOLS : [])].map(([k, v]) => (
                  <div key={k} style={{ display: 'flex', gap: 10, fontSize: 12.5, lineHeight: 1.45 }}>
                    <span style={{ width: 70, flexShrink: 0, fontFamily: MONO, color: C.dim }}>{k}</span><span style={{ color: C.dim }}>{v}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        <section style={card}>
          <h2 style={h2}>The address</h2>
          <p style={sub}>The same for everyone. It holds no password — Claude sends you to Pulse to sign in and approve.</p>
          <CopyRow value={MCP_URL} label="Pulse connector address" />
        </section>

        <section style={card}>
          <h2 style={h2}>Claude (web, desktop or phone)</h2>
          <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13, color: C.dim, lineHeight: 1.75 }}>
            <li>In Claude, open <b style={{ color: C.text }}>Settings → Connectors → Add custom connector</b>.</li>
            <li>Name it <b style={{ color: C.text }}>Pulse</b> and paste the address above.</li>
            <li>Choose <b style={{ color: C.text }}>Connect</b>. Pulse opens; sign in if asked, then <b style={{ color: C.text }}>Allow</b>.</li>
            <li>In a chat, switch Pulse on from the tools menu and ask away.</li>
          </ol>
          <p style={{ ...sub, margin: '10px 0 0' }}>On a team plan, an owner may need to add the connector for the organisation first.</p>
        </section>

        <section style={card}>
          <h2 style={h2}>Claude Code</h2>
          <p style={sub}>Run this once, then type <code style={{ fontFamily: MONO }}>/mcp</code> inside Claude Code and choose Pulse to sign in.</p>
          <CopyRow value={`claude mcp add --transport http pulse ${MCP_URL}`} label="Claude Code command" />
        </section>

        <section style={card}>
          <h2 style={h2}>Connected apps</h2>
          <p style={sub}>Apps you have allowed to use Pulse as you. Disconnecting stops it straight away.</p>
          {grants === null && <div style={{ fontSize: 12.5, color: C.muted }}>Loading…</div>}
          {grantErr === 'off' && <div style={{ fontSize: 12.5, color: C.amber, lineHeight: 1.5 }}>Sign-in for connectors is not switched on for Pulse yet, so nothing can connect. The Pulse admin turns it on in Supabase (Authentication → OAuth Server).</div>}
          {grantErr && grantErr !== 'off' && <div style={{ fontSize: 12.5, color: C.red }}>{grantErr}</div>}
          {grants && !grantErr && grants.length === 0 && <div style={{ fontSize: 12.5, color: C.muted }}>Nothing connected yet.</div>}
          {(grants || []).map(g => (
            <div key={g.client.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', borderTop: `1px solid ${C.border}`, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>{g.client.name || 'Unnamed app'}</div>
                <div style={{ fontSize: 12, color: C.muted }}>Allowed {when(g.granted_at)}{g.client.uri ? ` · ${g.client.uri}` : ''}</div>
              </div>
              <button type="button" onClick={() => revoke(g.client.id)} disabled={busy === g.client.id} style={{ ...btn(false), color: C.red }}>{busy === g.client.id ? '…' : 'Disconnect'}</button>
            </div>
          ))}
        </section>

        <section style={card}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 4 }}>
            <h2 style={{ ...h2, margin: 0, flex: 1 }}>Activity</h2>
            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: C.dim, cursor: 'pointer', minHeight: 36 }}>
              <input type="checkbox" checked={onlyWrites} onChange={e => setOnlyWrites(e.target.checked)} style={{ width: 16, height: 16, accentColor: '#c8963e' }} />Changes only
            </label>
          </div>
          <p style={sub}>{everyone ? 'Everything asked of Pulse through the connector, by anyone.' : 'What has been asked of Pulse through your connection.'} Latest 80.</p>
          {log === null && <div style={{ fontSize: 12.5, color: C.muted }}>Loading…</div>}
          {log && shown.length === 0 && <div style={{ fontSize: 12.5, color: C.muted }}>{onlyWrites && log.length ? 'No changes have been made through the connector.' : 'Nothing yet. It fills in as Claude is used.'}</div>}
          {shown.map(r => (
            <div key={r.id} style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '7px 0', borderTop: `1px solid ${C.border}`, fontSize: 12.5, flexWrap: 'wrap' }}>
              <span style={{ width: 96, flexShrink: 0, color: C.muted, fontFamily: MONO, fontSize: 11.5 }}>{when(r.at)}</span>
              <span style={{ flex: '1 1 200px', minWidth: 0, wordBreak: 'break-word' }}>
                <b style={{ color: r.write ? C.amber : C.text }}>{r.tool}</b>{r.target ? <span style={{ color: C.dim }}> · {r.target}</span> : null}
                {!r.ok && <span style={{ color: C.red }}> · refused{r.error ? `: ${r.error}` : ''}</span>}
                {r.ok && r.rows != null && <span style={{ color: C.muted }}> · {r.rows} row{r.rows === 1 ? '' : 's'}</span>}
              </span>
              {everyone && <span style={{ color: C.muted, fontSize: 11.5 }}>{(r.email || '').split('@')[0]}</span>}
            </div>
          ))}
        </section>
      </main>
    </div>
  )
}
