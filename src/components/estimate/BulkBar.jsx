// Bulk decisions on the workbench. Shows while lines are ticked: approve,
// reject (one optional reason for all of them) or undo. The per-line buttons
// in the drawer still work; this is the same decision for many lines at once.

import { useState, useEffect, useRef } from 'react'
import { fmt, itemTot, isCosted, bulkTargets } from '../../utils/estimateHelpers'

// A row's tick box. The click stays off the row, which would open the drawer,
// and passes on whether shift was held for a range. `mixed` shows a group
// that is partly ticked.
export function SelBox({ checked, mixed = false, label, onToggle }) {
  const ref = useRef(null)
  useEffect(() => { if (ref.current) ref.current.indeterminate = mixed }, [mixed])
  return (
    <label className="selc" onClick={e => e.stopPropagation()}>
      <input ref={ref} type="checkbox" className="selbox" checked={checked} aria-label={label}
        onChange={() => {}}
        onClick={e => { e.stopPropagation(); onToggle(e.shiftKey) }} />
    </label>
  )
}

export default function BulkBar({ lines, shownCount, onSelectAllShown, onClear, onDecide, flash }) {
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(null)   // the decision being saved
  const [err, setErr] = useState('')

  if (lines.length === 0) {
    return flash ? <div className="bulkbar bulk-flash" role="status">{flash}</div> : null
  }

  const value = lines.filter(isCosted).reduce((s, i) => s + itemTot(i), 0)
  const nApprove = bulkTargets(lines, 'approved').length
  const nReject  = bulkTargets(lines, 'rejected').length
  const nUndo    = bulkTargets(lines, 'pending').length

  async function run(decision, why) {
    if (busy) return
    setBusy(decision); setErr('')
    const e = await onDecide(decision, why)
    setBusy(null)
    if (e) setErr(e)
    else { setRejecting(false); setNote('') }
  }

  const plural = (n) => `${n} line${n === 1 ? '' : 's'}`

  return (
    <div className="bulkbar" role="region" aria-label="Bulk decision">
      <div className="bulk-sum">
        <b>{lines.length} selected</b>
        {value > 0 && <span> · ₹{fmt(value)}</span>}
        {lines.length < shownCount && (
          <button type="button" className="bulk-link" onClick={onSelectAllShown}>Select all {shownCount} shown</button>
        )}
      </div>

      {rejecting ? (
        <div className="bulk-acts">
          <input className="inp bulk-note" value={note} onChange={e => setNote(e.target.value)} autoFocus
            placeholder="Why (optional, applies to every line). E.g. landlord will arrange it"
            onKeyDown={e => {
              if (e.key === 'Enter') run('rejected', note)
              if (e.key === 'Escape') { e.stopPropagation(); setRejecting(false) }
            }} />
          <button type="button" className="bulk-btn" onClick={() => setRejecting(false)} disabled={!!busy}>Cancel</button>
          <button type="button" className="bulk-btn bulk-rej" onClick={() => run('rejected', note)} disabled={!!busy}>
            {busy === 'rejected' ? 'Saving…' : `Reject ${plural(nReject)}`}
          </button>
        </div>
      ) : (
        <div className="bulk-acts">
          <button type="button" className="bulk-btn bulk-app" onClick={() => run('approved')} disabled={!!busy || nApprove === 0}
            title={nApprove === 0 ? 'All selected lines are already approved' : undefined}>
            {busy === 'approved' ? 'Saving…' : `✓ Approve ${nApprove}`}
          </button>
          <button type="button" className="bulk-btn bulk-rej" onClick={() => setRejecting(true)} disabled={!!busy || nReject === 0}
            title={nReject === 0 ? 'All selected lines are already rejected' : undefined}>
            ✕ Reject {nReject}
          </button>
          {nUndo > 0 && (
            <button type="button" className="bulk-btn" onClick={() => run('pending')} disabled={!!busy}
              title="Put approved and rejected lines back to awaiting">
              {busy === 'pending' ? 'Saving…' : `Undo ${nUndo}`}
            </button>
          )}
          <button type="button" className="bulk-btn bulk-clr" onClick={onClear} disabled={!!busy} aria-label="Clear selection">Clear</button>
        </div>
      )}
      {err && <div className="bulk-err" role="alert">{err}</div>}
    </div>
  )
}
