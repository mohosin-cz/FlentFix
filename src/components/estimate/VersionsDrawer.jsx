// Version history for one estimate: like a sheet's version history. Every
// send saves a version; staff can also save one by hand (with a name) and
// restore any version. Restoring never loses anything: the database saves
// the current state first ("Before restoring vN"), copies vN's lines back,
// then saves the result ("Restored from vN"). See estimate_versions_and_link.sql.

import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { isCosted } from '../../utils/estimateHelpers'

const KIND = {
  sent:     { label: 'Sent',     color: 'var(--good)' },
  saved:    { label: 'Saved',    color: 'var(--blue)' },
  restored: { label: 'Restored', color: 'var(--gold)' },
}

const OFF = ['removed', 'excluded', 'rejected']

const rupees = n => `₹${Math.round(n || 0).toLocaleString('en-IN')}`
const lineTotal = i => ((parseFloat(i.material_cost) || 0) + (parseFloat(i.labour_cost) || 0)) * (Number(i.qty) || 1)
const counts = i => isCosted(i) && !OFF.includes(i.status || 'pending')

function when(v) {
  const d = new Date(v.created_at || v.sent_at)
  if (isNaN(d)) return ''
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}

function fetchVersions(estimateId) {
  return supabase
    .from('estimate_versions')
    .select('id, version_number, total, status, kind, label, created_by, created_at, sent_at, restored_from')
    .eq('estimate_id', estimateId)
    .order('version_number', { ascending: false })
}

export default function VersionsDrawer({ open, onClose, estimate, items, isLocked, onRestored }) {
  const [versions, setVersions] = useState(null)      // null while loading
  const [openId, setOpenId]     = useState(null)
  const [lines, setLines]       = useState({})        // version id -> snapshot lines
  const [label, setLabel]       = useState('')
  const [busy, setBusy]         = useState(null)      // 'save' | version id being restored
  const [err, setErr]           = useState(null)
  const [tick, setTick]         = useState(0)         // bump to re-read the list

  // Reset on open, during render (same pattern as RateDrawer)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) { setErr(null); setVersions(null) }
  }

  const estimateId = estimate?.id
  useEffect(() => {
    if (!open || !estimateId) return
    let alive = true
    fetchVersions(estimateId).then(({ data, error }) => {
      if (!alive) return
      if (error) { setErr(error.message); setVersions([]); return }
      setVersions(data || [])
    })
    return () => { alive = false }
  }, [open, estimateId, tick])

  const reload = () => setTick(t => t + 1)
  const loading = versions === null
  const list = versions || []

  async function toggle(v) {
    if (openId === v.id) { setOpenId(null); return }
    setOpenId(v.id)
    if (lines[v.id]) return
    const { data, error } = await supabase
      .from('estimate_version_items')
      .select('id, estimate_item_id, area, item_name, issue_description, material_cost, labour_cost, qty, cost_type, status, sort_order')
      .eq('version_id', v.id)
      .order('sort_order')
    if (error) { setErr(error.message); return }
    setLines(p => ({ ...p, [v.id]: data || [] }))
  }

  async function save() {
    setBusy('save'); setErr(null)
    const { error } = await supabase.rpc('estimate_save_version', { p_estimate_id: estimate.id, p_label: label.trim() || null })
    setBusy(null)
    if (error) { setErr(error.message); return }
    setLabel('')
    reload()
    onRestored?.()
  }

  async function restore(v) {
    const msg = `Restore v${v.version_number}?\n\nThe lines go back to v${v.version_number}'s wording and prices. ` +
      `Approve / reject decisions stay as they are; an approved line whose price changes goes back to awaiting.\n\n` +
      `Nothing is lost: the current state is saved as a version first.` +
      (estimate?.status && estimate.status !== 'draft' && !estimate?.link_revoked_at ? '\n\nThe landlord link is on, so the landlord sees the change straight away.' : '')
    if (!window.confirm(msg)) return
    setBusy(v.id); setErr(null)
    const { error } = await supabase.rpc('estimate_restore_version', { p_version_id: v.id })
    setBusy(null)
    if (error) { setErr(error.message); return }
    setOpenId(null)
    reload()
    onRestored?.()
  }

  const liveById = Object.fromEntries((items || []).map(i => [i.id, i]))
  const liveTotal = (items || []).filter(counts).reduce((s, i) => s + lineTotal(i), 0)

  return (
    <aside className={`dwr${open ? ' show' : ''}`} aria-hidden={!open} aria-label="Version history">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
        <div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 11, letterSpacing: '.08em', color: 'var(--muted)' }}>VERSION HISTORY</div>
          <div style={{ fontSize: 12, color: 'var(--ink2)', marginTop: 2 }}>Now: {rupees(liveTotal)}</div>
        </div>
        <button className="btn ghost tct tct-bare" onClick={onClose} aria-label="Close version history">✕</button>
      </div>

      {!isLocked && (
        <div style={{ display: 'flex', gap: 8, padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
          <input className="fld" style={{ flex: 1, minWidth: 0 }} value={label} onChange={e => setLabel(e.target.value)}
            placeholder="Name this version (optional)" aria-label="Version name"
            onKeyDown={e => { if (e.key === 'Enter') save() }} />
          <button className="btn primary tct tct-raised" onClick={save} disabled={busy === 'save'}>
            {busy === 'save' ? 'Saving…' : 'Save version'}
          </button>
        </div>
      )}

      {err && <div style={{ padding: '8px 16px', fontSize: 12, color: '#f87171', fontFamily: 'var(--mono)' }}>⚠ {err}</div>}

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {loading && <div style={{ padding: 16, fontSize: 12, color: 'var(--muted)' }}>Loading…</div>}
        {!loading && !list.length && (
          <div style={{ padding: 16, fontSize: 12, color: 'var(--muted)' }}>
            No versions yet. Sending saves one, or use Save version above.
          </div>
        )}

        {list.map((v, idx) => {
          const k = KIND[v.kind] || KIND.sent
          const isOpen = openId === v.id
          const vl = lines[v.id]
          return (
            <div key={v.id} style={{ borderBottom: '1px solid var(--line)', background: isOpen ? 'var(--panel2)' : 'none' }}>
              <button onClick={() => toggle(v)} aria-expanded={isOpen}
                style={{ width: '100%', textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', padding: '12px 16px', color: 'var(--ink)', display: 'flex', flexDirection: 'column', gap: 4, minHeight: 44 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <b style={{ fontFamily: 'var(--mono)', fontSize: 13 }}>v{v.version_number}</b>
                  <span className="pill" style={{ color: k.color, borderColor: 'currentColor' }}>{k.label.toUpperCase()}</span>
                  {idx === 0 && <span className="pill" style={{ color: 'var(--gold)', borderColor: 'rgba(227,170,90,.4)' }}>LATEST</span>}
                  <span style={{ marginLeft: 'auto', fontFamily: 'var(--mono)', fontSize: 13 }}>{rupees(v.total)}</span>
                </span>
                {v.label && <span style={{ fontSize: 13, color: 'var(--ink2)' }}>{v.label}</span>}
                <span style={{ fontSize: 11, color: 'var(--muted)', fontFamily: 'var(--mono)' }}>
                  {when(v)}{v.created_by ? ` · ${v.created_by.split('@')[0]}` : ''}
                </span>
              </button>

              {isOpen && (
                <div style={{ padding: '0 16px 14px' }}>
                  {!vl ? (
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>Loading lines…</div>
                  ) : !vl.length ? (
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>This version has no saved lines.</div>
                  ) : (
                    <>
                      <div style={{ fontSize: 11, color: 'var(--muted)', fontFamily: 'var(--mono)', marginBottom: 8 }}>
                        {vl.length} lines · {rupees(v.total)} then · {rupees(liveTotal)} now
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        {vl.map(l => {
                          const live = liveById[l.estimate_item_id]
                          const then = lineTotal(l)
                          const now  = live ? lineTotal(live) : null
                          const off  = OFF.includes(l.status || 'pending')
                          const nil  = !isCosted(l)
                          const changed = live && !nil && now !== then
                          return (
                            <div key={l.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12, padding: '4px 0', opacity: off ? 0.55 : 1 }}>
                              <span style={{ flex: 1, minWidth: 0 }}>
                                <span style={{ color: 'var(--ink)' }}>{l.item_name}</span>
                                <span style={{ color: 'var(--muted)' }}> · {l.area}</span>
                                {off && <span style={{ color: 'var(--clay)', fontFamily: 'var(--mono)', fontSize: 10 }}> {l.status.toUpperCase()}</span>}
                                {!live && <span style={{ color: 'var(--muted)', fontFamily: 'var(--mono)', fontSize: 10 }}> GONE</span>}
                              </span>
                              <span style={{ fontFamily: 'var(--mono)', whiteSpace: 'nowrap', textDecoration: off ? 'line-through' : 'none' }}>
                                {nil ? 'nil' : rupees(then)}
                              </span>
                              {changed && (
                                <span style={{ fontFamily: 'var(--mono)', whiteSpace: 'nowrap', color: 'var(--muted)', fontSize: 11 }} title="Price on the estimate now">
                                  now {rupees(now)}
                                </span>
                              )}
                            </div>
                          )
                        })}
                      </div>
                      {!isLocked && idx !== 0 && (
                        <button className="btn ghost tct tct-raised" style={{ marginTop: 12, width: '100%' }}
                          onClick={() => restore(v)} disabled={!!busy}>
                          {busy === v.id ? 'Restoring…' : `Restore v${v.version_number}`}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </aside>
  )
}
