import { useState, useEffect, useRef } from 'react'
import { supabase } from '../../lib/supabase'
import { pidStatus, pidStatusMessage } from '../../utils/pidStatus'

// The Properties page's + button: create a PID before its inspection.
//
// A property normally enters Pulse when its inspection starts. This makes one
// without, so it asks for a reason and says plainly what is missing. The write
// is property_create_without_inspection() (property_create_no_inspection.sql),
// which checks the PID again, keeps the reason on the property and in its
// journey log, and fills name / landlord / flat / map from the Holy Grail.

const C = {
  panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', border: 'var(--border, #2e3040)',
  text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)',
  accent: 'var(--accent, #c8963e)', red: '#b0645b', green: '#6f9a7e', amber: '#c8963e',
}
const MONO = 'var(--font-mono, monospace)'
const TYPES = [['apartment', 'Apartment'], ['independent_home', 'Independent home'], ['enterprise', 'Enterprise']]
const REASONS = [
  'Setup is booked before the inspection can happen',
  'Landlord has not given access for an inspection yet',
  'Needed now to log payments or work orders',
  'Revamp of a home Flent already runs',
]
const MIN_REASON = 10

const CSS = `
.cp-ov{position:fixed;inset:0;background:rgba(0,0,0,.6);backdrop-filter:blur(4px);display:flex;align-items:flex-start;justify-content:center;z-index:10001;padding:min(8vh,64px) 24px 24px}
.cp-sh{width:100%;max-width:520px;max-height:calc(100svh - min(8vh,64px) - 24px);overflow:auto;background:${C.panel};border:1px solid ${C.border};border-radius:14px;padding:22px 22px 18px;box-shadow:0 24px 64px rgba(0,0,0,.5);display:grid;gap:14px;color:${C.text}}
.cp-lbl{font-size:11.5px;font-weight:600;color:${C.dim};margin-bottom:6px;display:block}
.cp-in{width:100%;box-sizing:border-box;height:40px;padding:0 12px;border-radius:8px;border:1px solid ${C.border};background:${C.input};color:${C.text};font-size:14px;font-family:inherit;outline:none}
.cp-in:focus,.cp-ta:focus{border-color:${C.accent}}
.cp-ta{width:100%;box-sizing:border-box;min-height:74px;padding:10px 12px;border-radius:8px;border:1px solid ${C.border};background:${C.input};color:${C.text};font-size:13.5px;font-family:inherit;outline:none;resize:vertical;line-height:1.5}
.cp-chip{min-height:30px;padding:0 10px;border-radius:999px;border:1px solid ${C.border};background:transparent;color:${C.dim};font-size:12px;font-family:inherit;cursor:pointer;text-align:left}
.cp-chip:hover,.cp-chip[aria-pressed=true]{border-color:rgba(200,150,62,.55);color:${C.accent};background:rgba(200,150,62,.08)}
.cp-seg{display:flex;gap:6px;flex-wrap:wrap}
.cp-btn{min-height:40px;padding:0 16px;border-radius:8px;font-size:13px;font-weight:700;font-family:inherit;cursor:pointer}
.cp-chip:focus-visible,.cp-btn:focus-visible{outline:2px solid ${C.accent};outline-offset:2px}
@media (max-width:640px){.cp-ov{align-items:flex-end;padding:0}.cp-sh{max-width:none;border-radius:14px 14px 0 0;max-height:92svh;padding:18px 16px calc(16px + env(safe-area-inset-bottom))}.cp-in,.cp-ta{font-size:16px}.cp-btn{min-height:44px;flex:1}}
`

export default function CreatePidModal({ onClose, onCreated }) {
  const [pid, setPid] = useState('')
  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [type, setType] = useState('apartment')
  const [reason, setReason] = useState('')
  const [result, setResult] = useState({ pid: '', state: 'idle', sheet: null })   // the last PID checked
  const [waiting, setWaiting] = useState([])               // sheet PIDs not in Pulse yet
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const pidRef = useRef(null)

  useEffect(() => { pidRef.current?.focus() }, [])
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])  // onClose comes from the parent

  // New in the Holy Grail but not in Pulse yet: the likeliest PIDs to create.
  useEffect(() => {
    let off = false
    Promise.all([
      supabase.from('sheet_properties').select('pid, property_name, first_seen_at').order('first_seen_at', { ascending: false }).limit(60),
      supabase.from('properties').select('pid'),
    ]).then(([sp, pr]) => {
      if (off || sp.error) return
      const have = new Set((pr.data || []).map(p => String(p.pid)))
      setWaiting((sp.data || []).filter(r => !have.has(String(r.pid))).sort((a, b) => Number(b.pid) - Number(a.pid)).slice(0, 6))
    })
    return () => { off = true }
  }, [])

  // Check the PID as it is typed: is it free, and what does the Holy Grail say about it?
  useEffect(() => {
    const v = pid.trim()
    if (!v) return
    let off = false
    const t = setTimeout(async () => {
      const [st, sp] = await Promise.all([
        pidStatus(v),
        supabase.from('sheet_properties').select('pid, property_name, landlord_name, flat_no, floor, units, rent_start_date').eq('pid', v).maybeSingle(),
      ])
      if (off) return
      setResult({ pid: v, state: st.state === 'free' ? 'free' : 'held', msg: pidStatusMessage(st), sheet: sp.data || null })
      if (!nameTouched) setName(st.state === 'free' ? (sp.data?.property_name || '') : '')
    }, 300)
    return () => { off = true; clearTimeout(t) }
  }, [pid, nameTouched])

  // what is on screen is always about the PID typed now
  const check = !pid.trim() ? { state: 'idle' } : result.pid === pid.trim() ? result : { state: 'checking' }
  const sheet = check.state === 'idle' || check.state === 'checking' ? null : result.sheet

  const validPid = /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/.test(pid.trim())
  const reasonOk = reason.trim().length >= MIN_REASON
  const canCreate = validPid && check.state === 'free' && reasonOk && !busy

  const create = async (e) => {
    e.preventDefault()
    if (!canCreate) return
    setBusy(true); setErr('')
    const { data, error } = await supabase.rpc('property_create_without_inspection', {
      p_pid: pid.trim(), p_name: name.trim() || null, p_type: type, p_reason: reason.trim(),
    })
    setBusy(false)
    if (error) { setErr(error.message.replace(/^.*?:\s*(?=[A-Z])/, '')); return }
    onCreated(data?.pid || pid.trim())
  }

  return (
    <div className="cp-ov" onClick={() => !busy && onClose()}>
      <style>{CSS}</style>
      <form className="cp-sh" role="dialog" aria-modal="true" aria-labelledby="cp-title" onClick={e => e.stopPropagation()} onSubmit={create}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h2 id="cp-title" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>New PID without an inspection</h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" style={{ marginLeft: 'auto', background: 'none', border: 'none', color: C.muted, fontSize: 20, cursor: 'pointer', padding: 4, lineHeight: 1 }}>×</button>
        </div>

        {/* the warning */}
        <div role="note" style={{ display: 'grid', gridTemplateColumns: '20px 1fr', gap: 10, padding: '11px 12px', borderRadius: 10, background: 'rgba(200,150,62,0.10)', border: '1px solid rgba(200,150,62,0.35)', fontSize: 12.5, lineHeight: 1.55, color: C.text }}>
          <span aria-hidden="true" style={{ color: C.amber, fontWeight: 800, fontSize: 15, lineHeight: 1.3 }}>!</span>
          <span>
            <b style={{ color: C.amber }}>No inspection will exist for this property.</b> It starts at “Property created, no inspection” and stays flagged on the journey until one is done.
            Estimates are built from an inspection, so you’ll still need one before estimating. Use this only when the property has to exist first.
          </span>
        </div>

        {/* PID */}
        <div>
          <label className="cp-lbl" htmlFor="cp-pid">PID</label>
          <input id="cp-pid" ref={pidRef} className="cp-in" value={pid} onChange={e => setPid(e.target.value.replace(/\s/g, ''))} placeholder="e.g. 302" inputMode="numeric" autoComplete="off" maxLength={20}
            style={{ fontFamily: MONO, borderColor: check.state === 'held' ? C.red : check.state === 'free' && validPid ? 'rgba(111,154,126,0.6)' : undefined }} aria-describedby="cp-pid-state" />
          <div id="cp-pid-state" style={{ fontSize: 12, marginTop: 6, minHeight: 17, lineHeight: 1.45 }}>
            {pid && !validPid ? <span style={{ color: C.red }}>Letters, numbers or dashes only.</span>
              : check.state === 'checking' ? <span style={{ color: C.muted }}>Checking…</span>
              : check.state === 'held' ? <span style={{ color: C.red }}>{check.msg}</span>
              : check.state === 'free' ? <span style={{ color: C.green }}>PID {pid.trim()} is free.</span>
              : null}
          </div>
          {!pid && waiting.length > 0 && (
            <div style={{ marginTop: 2 }}>
              <div style={{ fontSize: 11, color: C.muted, marginBottom: 6 }}>In the Holy Grail, not in Pulse yet</div>
              <div className="cp-seg">
                {waiting.map(w => (
                  <button key={w.pid} type="button" className="cp-chip" onClick={() => setPid(String(w.pid))} title={w.property_name || ''}>
                    <b style={{ fontFamily: MONO, color: C.accent, marginRight: 6 }}>{w.pid}</b>{(w.property_name || '').slice(0, 26)}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {sheet && check.state === 'free' && (
          <div style={{ padding: '10px 12px', borderRadius: 10, border: `1px solid ${C.border}`, background: C.input, fontSize: 12.5, lineHeight: 1.55 }}>
            <div style={{ fontSize: 11, color: C.muted, marginBottom: 2 }}>From the Holy Grail — filled in on create</div>
            <b>{sheet.property_name || '—'}</b>
            <div style={{ color: C.dim }}>
              {[sheet.landlord_name, sheet.flat_no && `Flat ${sheet.flat_no}`, sheet.floor && `floor ${sheet.floor}`, sheet.units && `${sheet.units} unit${sheet.units === '1' ? '' : 's'}`].filter(Boolean).join(' · ')}
            </div>
          </div>
        )}

        {/* name + type */}
        <div>
          <label className="cp-lbl" htmlFor="cp-name">Property name <span style={{ fontWeight: 400, color: C.muted }}>(optional{sheet && check.state === 'free' ? ' — from the Holy Grail' : ''})</span></label>
          <input id="cp-name" className="cp-in" value={name} onChange={e => { setName(e.target.value); setNameTouched(true) }} placeholder={sheet?.property_name || 'Name it later, or leave it to the Holy Grail'} maxLength={120} />
        </div>
        <div>
          <span className="cp-lbl" id="cp-type">Type</span>
          <div className="cp-seg" role="radiogroup" aria-labelledby="cp-type">
            {TYPES.map(([k, l]) => (
              <button key={k} type="button" role="radio" aria-checked={type === k} aria-pressed={type === k} className="cp-chip" onClick={() => setType(k)}>{l}</button>
            ))}
          </div>
        </div>

        {/* reason */}
        <div>
          <label className="cp-lbl" htmlFor="cp-reason">Why create it without an inspection? <span style={{ color: C.red }}>*</span></label>
          <div className="cp-seg" style={{ marginBottom: 8 }}>
            {REASONS.map(r => (
              <button key={r} type="button" className="cp-chip" aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>
            ))}
          </div>
          <textarea id="cp-reason" className="cp-ta" value={reason} onChange={e => setReason(e.target.value)} maxLength={500}
            placeholder="Pick one above or write your own. This is saved on the property and in its journey." />
          <div style={{ fontSize: 11, color: reason && !reasonOk ? C.red : C.muted, marginTop: 4 }}>
            {reason && !reasonOk ? `A few more words — at least ${MIN_REASON} characters.` : 'Required. Everyone opening this PID will see it.'}
          </div>
        </div>

        {err && <div role="alert" style={{ fontSize: 12.5, color: C.red }}>{err}</div>}

        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" className="cp-btn" onClick={onClose} disabled={busy} style={{ border: `1px solid ${C.border}`, background: C.input, color: C.dim }}>Cancel</button>
          <button type="submit" className="cp-btn" disabled={!canCreate}
            style={{ border: '1px solid rgba(200,150,62,0.5)', background: canCreate ? 'rgba(200,150,62,0.16)' : C.input, color: canCreate ? C.accent : C.muted, cursor: canCreate ? 'pointer' : 'not-allowed' }}>
            {busy ? 'Creating…' : `Create PID${validPid && pid ? ` ${pid.trim()}` : ''} without inspection`}
          </button>
        </div>
      </form>
    </div>
  )
}
