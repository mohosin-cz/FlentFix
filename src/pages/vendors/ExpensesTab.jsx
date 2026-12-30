import { useState, useEffect, useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useIsMobile } from '../../hooks/useIsMobile'
import { initials, avatarColor, signedDocUrls, signedDocUrl } from '../../utils/vendorHub'
import { isPdfPath, typeForPath } from '../../utils/assetFiles'
import DocViewer from '../../components/vendor/DocViewer'
import SearchField from '../../components/vendor/SearchField'
import { CATEGORY, SUB, VEHICLE, travelOf, rpcWithTravel, whatOf, METHOD, M, statusOf, num, rupee, todayIST, dayLabel, whenLabel, budgetUse, budgetTone } from '../../utils/expenses'

// Vendor management → Expenses.
//
// Four views, one row of tabs:
//   To do     — what is waiting: bills to verify (oldest first), vendors to pay
//               back (one payment each), and a rail with this month's money,
//               the budgets, and bills missing from a property's payment log.
//   All bills — every bill as a table: search, filter, sort, total, CSV.
//   Budgets   — money a vendor is carrying, what is left, and the top-up.
//   Spend     — where verified money went: by kind, vendor, property, month.
//
// Rules live in the database (vendor_expenses.sql). A budget bill is verified
// but never paid — that money moved when the budget was funded.

const F = "var(--font-nav, 'Urbanist', 'Poppins', sans-serif)"
const MONO = 'var(--font-mono, monospace)'
const C = { text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)', border: 'var(--border, #2e3040)', panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', bg: 'var(--bg, #16171f)', accent: 'var(--accent, #c8963e)' }

// ── small pieces ───────────────────────────────────────────────────────────
function Chip({ ink, soft, children, title }) {
  return <span title={title} style={{ display: 'inline-flex', alignItems: 'center', fontSize: 11.5, fontWeight: 600, color: ink, background: soft, borderRadius: 6, padding: '2px 8px', whiteSpace: 'nowrap' }}>{children}</span>
}
function Btn({ tone, children, onClick, disabled, title, small }) {
  const t = tone === 'ok' ? { b: `${M.green}88`, bg: M.greenSoft, c: M.green }
    : tone === 'no' ? { b: `${M.red}88`, bg: M.redSoft, c: M.red }
    : tone === 'primary' ? { b: 'rgba(200,150,62,0.45)', bg: 'rgba(200,150,62,0.12)', c: C.accent }
    : { b: C.border, bg: C.input, c: C.dim }
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title}
      style={{ minHeight: small ? 32 : 38, padding: small ? '0 10px' : '0 13px', borderRadius: 8, border: `1px solid ${t.b}`, background: t.bg, color: t.c, fontWeight: 600, fontSize: 12.5, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1, whiteSpace: 'nowrap', fontFamily: F }}>
      {children}
    </button>
  )
}
function Warn({ tone = 'warn', children }) {
  const ink = tone === 'warn' ? M.red : tone === 'amber' ? M.amber : tone === 'ok' ? M.green : M.blue
  const soft = tone === 'warn' ? M.redSoft : tone === 'amber' ? M.amberSoft : tone === 'ok' ? M.greenSoft : M.blueSoft
  return <div style={{ borderLeft: `3px solid ${ink}`, background: soft, borderRadius: '0 8px 8px 0', padding: '7px 10px', fontSize: 12.5, color: C.text, lineHeight: 1.45 }}>{children}</div>
}
function Avatar({ name, size = 30 }) {
  const c = avatarColor(name || '?')
  return <span style={{ width: size, height: size, borderRadius: '50%', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: size * 0.36, fontWeight: 700, background: c + '22', color: c, border: `1px solid ${c}55` }}>{initials(name || '?')}</span>
}
const inputStyle = { minHeight: 38, padding: '0 10px', fontSize: 13, color: C.text, background: C.input, border: `1px solid ${C.border}`, borderRadius: 8, outline: 'none', fontFamily: F, boxSizing: 'border-box' }
function Select({ value, onChange, options, label, style }) {
  return (
    <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} style={{ ...inputStyle, paddingRight: 8, ...style }}>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  )
}
function Field({ label, children, hint }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
      <span style={{ fontSize: 12, color: C.muted }}>{label}</span>
      {children}
      {hint && <span style={{ fontSize: 11.5, color: C.muted }}>{hint}</span>}
    </label>
  )
}
function Sheet({ title, onClose, children, phone, wide }) {
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div onClick={e => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(8,9,13,0.6)', display: 'flex', alignItems: phone ? 'flex-end' : 'center', justifyContent: 'center', padding: phone ? 0 : 20 }}>
      <div role="dialog" aria-label={title} style={{ width: '100%', maxWidth: wide ? 620 : 480, maxHeight: phone ? '90vh' : '88vh', overflowY: 'auto', background: C.panel, border: `1px solid ${C.border}`, borderRadius: phone ? '16px 16px 0 0' : 14, paddingBottom: 'env(safe-area-inset-bottom)', fontFamily: F, color: C.text }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '13px 16px', borderBottom: `1px solid ${C.border}`, position: 'sticky', top: 0, background: C.panel, zIndex: 1 }}>
          <span style={{ flex: 1, fontSize: 15, fontWeight: 600 }}>{title}</span>
          <button type="button" onClick={onClose} aria-label="Close" style={{ width: 34, height: 34, borderRadius: 8, border: `1px solid ${C.border}`, background: C.input, color: C.dim, cursor: 'pointer', fontSize: 14 }}>✕</button>
        </div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>{children}</div>
      </div>
    </div>
  )
}
function Empty({ icon, title, children }) {
  return (
    <div style={{ padding: '34px 20px', textAlign: 'center' }}>
      {icon && <div style={{ fontSize: 26, marginBottom: 8 }}>{icon}</div>}
      <div style={{ fontSize: 14, fontWeight: 600 }}>{title}</div>
      <div style={{ fontSize: 12.5, color: C.muted, marginTop: 5, lineHeight: 1.5, maxWidth: 380, marginInline: 'auto' }}>{children}</div>
    </div>
  )
}

// How it was paid, when, and the reference — shared by pay / open / top-up.
function PayFields({ v, set, today }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
      <Field label="Paid on"><input type="date" value={v.on} max={today} onChange={e => set({ ...v, on: e.target.value })} style={inputStyle} /></Field>
      <Field label="How"><Select label="Payment method" value={v.method} onChange={m => set({ ...v, method: m })} options={Object.entries(METHOD)} /></Field>
      <div style={{ gridColumn: '1 / -1' }}>
        <Field label="Reference (optional)" hint="UTR or transaction ID, so it can be found in the bank later">
          <input value={v.ref} onChange={e => set({ ...v, ref: e.target.value })} placeholder="e.g. UTR 4321…" style={inputStyle} />
        </Field>
      </div>
    </div>
  )
}

// ── the bill's files ───────────────────────────────────────────────────────
function Docs({ paths }) {
  const [urls, setUrls] = useState(null)
  const [open, setOpen] = useState(null)
  const key = (paths || []).join('|')
  useEffect(() => {
    let alive = true
    signedDocUrls(supabase, paths || [], 600).then(m => { if (alive) setUrls(m) })
    return () => { alive = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!paths?.length) return <Warn tone="amber">No file attached.</Warn>
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {paths.map((p, i) => {
          const u = urls?.[p]
          return (
            <button key={p} type="button" onClick={() => u && setOpen(p)} title="Open"
              style={{ width: 104, height: 104, padding: 0, borderRadius: 10, border: `1px solid ${C.border}`, background: C.input, cursor: u ? 'zoom-in' : 'default', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', color: C.dim, fontSize: 12, fontFamily: F }}>
              {isPdfPath(p) ? <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}><span style={{ fontSize: 13, fontWeight: 700 }}>PDF</span>File {i + 1}</span>
                : u ? <img src={u} alt={`Bill file ${i + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                : urls ? 'Could not load' : '…'}
            </button>
          )
        })}
      </div>
      <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>Tap a file to open it full size.</div>
      {open && urls?.[open] && <DocViewer url={urls[open]} name={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

// ── checks ─────────────────────────────────────────────────────────────────
// What attendance says about a claim. Vendors punch in at every property they
// go to, so a claim against a property on a day can be checked against where
// they actually were.
function attendanceRead(e) {
  const a = e.att
  if (!a) return null
  const sites = (a.sites || []).map(s => `${s.name || 'PID ' + s.pid} (${s.at})`).join(', ')
  if (a.on_leave) return { tone: 'warn', short: 'On leave', text: <><b>On approved leave that day.</b>{sites ? ` Attendance shows: ${sites}.` : ' No attendance either.'}</> }
  if (a.state === 'match') return { tone: 'ok', short: 'Was there', text: <><b>Attendance confirms it.</b> Punched in at this property at {a.at} that day.</> }
  if (a.state === 'other') return { tone: 'warn', short: 'Not at this PID', text: <><b>Attendance does not match.</b> That day they punched in at {sites || 'another place'} — not at PID {e.pid}.</> }
  if (a.state === 'none') return { tone: 'amber', short: 'No attendance', text: <><b>No attendance that day.</b> They did not punch in anywhere on {dayLabel(e.spent_on)}.</> }
  // no property on the claim: nothing to match, but where they were is still useful
  if (sites) return { tone: 'info', short: '', text: <>No property on this claim. That day they punched in at {sites}.</> }
  return { tone: 'info', short: '', text: <>No property on this claim, and no attendance that day.</> }
}

// Copy a claim's bill files into the property's own bill store, so the payment
// row carries the invoice the same way a hand-logged payment does.
async function copyBillsToProperty(paths, pid) {
  const out = []
  for (const path of paths || []) {
    const url = await signedDocUrl(supabase, path, 300)
    const res = await fetch(url)
    if (!res.ok) throw new Error('Could not read the bill file')
    const blob = await res.blob()
    const ext = (path.split('.').pop() || 'bin').toLowerCase()
    const mime = typeForPath(path) || blob.type || 'application/octet-stream'
    const dest = `${pid}/${crypto.randomUUID()}.${ext}`
    const { error } = await supabase.storage.from('property-bills').upload(dest, blob, { contentType: mime, upsert: false })
    if (error) throw error
    out.push({ path: dest, filename: `vendor-bill.${ext}`, mime, size: String(blob.size) })
  }
  return out
}

// A claim against a property and that property's payment log.
function PaymentLog({ e, onChanged }) {
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  if (!e.pid || e.status === 'rejected') return null
  const ready = e.status === 'approved' || e.status === 'paid'
  const where = e.property || `PID ${e.pid}`

  async function add() {
    setBusy('add'); setErr('')
    try {
      const bills = await copyBillsToProperty(e.docs, e.pid)
      const { error } = await supabase.rpc('vendor_expense_log_payment', { p_id: e.id, p_bills: bills })
      if (error) throw error
      onChanged(true)
    } catch (x) { setErr(x.message || 'Could not add it') }
    setBusy('')
  }
  async function link(id) {
    setBusy(id ? 'link' : 'unlink'); setErr('')
    const { error } = await supabase.rpc('vendor_expense_link_payment', { p_id: e.id, p_payment: id })
    setBusy('')
    if (error) { setErr(error.message); return }
    onChanged(true)
  }

  if (e.payment) {
    return (
      <Warn tone="ok">
        <b>In {where}’s payment log.</b> {rupee(e.payment.amount)} · {e.payment.payee}{e.payment.paid_on ? ` · ${dayLabel(e.payment.paid_on)}` : ''}.{' '}
        <a href={`/properties/${e.pid}/payments`} style={{ color: C.accent }}>Open the log</a>
        {' · '}<button type="button" onClick={() => link(null)} disabled={!!busy} style={{ background: 'none', border: 'none', padding: 0, color: C.muted, cursor: 'pointer', fontSize: 12, textDecoration: 'underline', fontFamily: F }}>not this one</button>
        {err && <div style={{ color: M.red, marginTop: 4 }}>{err}</div>}
      </Warn>
    )
  }
  const m = e.payment_match
  return (
    <Warn tone={ready ? 'amber' : 'info'}>
      <div><b>Not in {where}’s payment log.</b> {ready ? 'This spend is not counted against the property yet.' : 'Once verified, it can be added to the property’s spend in one step.'}</div>
      {m && (
        <div style={{ marginTop: 5 }}>
          A payment already there looks like it: <b>{rupee(m.amount)}</b> · {m.payee || 'no payee'}{m.paid_on ? ` · ${dayLabel(m.paid_on)}` : ''}{m.description ? ` · ${m.description}` : ''}{m.by ? ` · logged by ${m.by}` : ''}.
        </div>
      )}
      {ready && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          {m && <Btn small tone="primary" onClick={() => link(m.id)} disabled={!!busy}>{busy === 'link' ? 'Linking…' : 'Yes, it is that one'}</Btn>}
          <Btn small tone={m ? undefined : 'primary'} onClick={add} disabled={!!busy}>
            {busy === 'add' ? 'Adding…' : `${m ? 'No — add' : 'Add'} ${rupee(e.counted)} to PID ${e.pid} with the bill`}
          </Btn>
        </div>
      )}
      {err && <div style={{ color: M.red, marginTop: 6 }}>{err}</div>}
    </Warn>
  )
}

// Correct what the vendor typed.
function EditBill({ e, properties, today, onDone, onCancel }) {
  const [f, setF] = useState({ amount: String(num(e.amount)), category: e.category, sub: e.sub || '', spent_on: e.spent_on, pid: e.pid || '', merchant: e.merchant || '', note: e.note || '', vehicle: e.vehicle || '', people: e.people ? String(e.people) : '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const set = (k, v) => setF(x => ({ ...x, [k]: v }))
  const prop = properties.find(p => p.pid === f.pid.trim())
  const badPid = f.pid.trim() && !prop

  async function save() {
    setBusy(true); setErr('')
    const { error } = await rpcWithTravel(supabase, 'vendor_expense_edit', { p_id: e.id, p_amount: Number(f.amount), p_category: f.category, p_spent_on: f.spent_on, p_pid: f.pid.trim() || null, p_merchant: f.merchant.trim() || null, p_note: f.note.trim() || null, p_sub: f.category === 'materials' ? (f.sub || null) : null, p_vehicle: f.category === 'travel' ? (f.vehicle || null) : null, p_people: f.category === 'travel' && Number(f.people) > 0 ? Number(f.people) : null })
    setBusy(false)
    if (error) { setErr(error.message); return }
    onDone()
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, border: `1px solid ${C.accent}`, borderRadius: 10 }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>Correct the details</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <Field label="Amount"><input value={f.amount} inputMode="decimal" onChange={ev => set('amount', ev.target.value.replace(/[^0-9.]/g, ''))} style={{ ...inputStyle, fontWeight: 600 }} /></Field>
        <Field label="What it was for"><Select label="Category" value={f.category} onChange={v => set('category', v)} options={Object.entries(CATEGORY).map(([k, v]) => [k, v.label])} /></Field>
        {f.category === 'materials' && (
          <Field label="Bought or paid for"><Select label="Job cost" value={f.sub} onChange={v => set('sub', v)} options={[['', 'Not said'], ...Object.entries(SUB).map(([k, v]) => [k, v.label])]} /></Field>
        )}
        {f.category === 'travel' && (
          <Field label="Travelled by"><Select label="Vehicle" value={f.vehicle} onChange={v => set('vehicle', v)} options={[['', 'Not said'], ...Object.entries(VEHICLE)]} /></Field>
        )}
        {f.category === 'travel' && (
          <Field label="People travelled"><input value={f.people} inputMode="numeric" placeholder="Not said" onChange={ev => set('people', ev.target.value.replace(/[^0-9]/g, '').slice(0, 2))} style={inputStyle} /></Field>
        )}
        <Field label="Spent on"><input type="date" value={f.spent_on} max={today} onChange={ev => set('spent_on', ev.target.value)} style={inputStyle} /></Field>
        <Field label="Property (PID)" hint={badPid ? undefined : prop ? prop.name : 'Leave empty if it was not for one property'}>
          <input value={f.pid} list="exp-pids" onChange={ev => set('pid', ev.target.value)} placeholder="PID or name" style={{ ...inputStyle, borderColor: badPid ? M.red : C.border }} />
          <datalist id="exp-pids">{properties.map(p => <option key={p.pid} value={p.pid}>{p.name}</option>)}</datalist>
          {badPid && <span style={{ fontSize: 11.5, color: M.red }}>No property with that PID — pick one from the list</span>}
        </Field>
        <Field label="Paid to"><input value={f.merchant} maxLength={80} onChange={ev => set('merchant', ev.target.value)} style={inputStyle} /></Field>
        <Field label="Note"><input value={f.note} maxLength={400} onChange={ev => set('note', ev.target.value)} style={inputStyle} /></Field>
      </div>
      {err && <Warn>{err}</Warn>}
      <div style={{ display: 'flex', gap: 8 }}>
        <Btn tone="primary" onClick={save} disabled={busy || !(Number(f.amount) > 0) || !f.spent_on || badPid || (f.category === 'travel' && f.people !== '' && !(Number(f.people) >= 1 && Number(f.people) <= 20))}>{busy ? 'Saving…' : 'Save corrections'}</Btn>
        <Btn onClick={onCancel} disabled={busy}>Cancel</Btn>
      </div>
      <div style={{ fontSize: 11.5, color: C.muted }}>What the vendor first sent is kept, and they see that it was corrected.</div>
    </div>
  )
}

// ── one bill, opened ───────────────────────────────────────────────────────
function BillSheet({ e, budget, properties, today, phone, nav, onClose, onChanged, onPay, onLog }) {
  const [mode, setMode] = useState('')          // '' · 'reject' · 'edit'
  const [amount, setAmount] = useState(String(num(e.amount)))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const st = statusOf(e)
  const cat = whatOf(e)
  const amt = Number(amount)
  const changed = amt > 0 && amt !== num(e.amount)
  const att = attendanceRead(e)
  const canEdit = (e.status === 'submitted' || e.status === 'approved') && !e.payment
  const orig = e.original
  const diffs = orig ? [
    num(orig.amount) !== num(e.amount) && `amount ${rupee(orig.amount)} → ${rupee(e.amount)}`,
    (orig.category !== e.category || (orig.sub || '') !== (e.sub || '')) && `${whatOf(orig).label} → ${whatOf(e).label}`,
    orig.spent_on !== e.spent_on && `date ${dayLabel(orig.spent_on)} → ${dayLabel(e.spent_on)}`,
    (orig.pid || '') !== (e.pid || '') && `property ${orig.pid ? 'PID ' + orig.pid : 'none'} → ${e.pid ? 'PID ' + e.pid : 'none'}`,
    (orig.merchant || '') !== (e.merchant || '') && `paid to “${orig.merchant || '—'}” → “${e.merchant || '—'}”`,
    (orig.note || '') !== (e.note || '') && 'note changed',
    'vehicle' in orig && travelOf({ ...orig, category: 'travel' }) !== travelOf({ ...e, category: 'travel' }) && `travel ${travelOf({ ...orig, category: 'travel' }) || 'not said'} → ${travelOf({ ...e, category: 'travel' }) || 'not said'}`,
  ].filter(Boolean) : []

  async function run(fn, then) {
    setBusy(true); setErr('')
    const { error } = await fn()
    setBusy(false)
    if (error) { setErr(error.message); return }
    if (then) then(); else onChanged()
  }
  // a budget bill is never paid out, so verifying it is the last step: ask about the property's log now
  const approve = () => run(() => supabase.rpc('vendor_expense_review', { p_id: e.id, p_ok: true, p_amount: amt, p_note: note.trim() || null }),
    e.source === 'budget' && e.pid && !e.payment ? () => onLog([e]) : null)
  const reject = () => run(() => supabase.rpc('vendor_expense_review', { p_id: e.id, p_ok: false, p_note: note.trim() || null }))
  const reopen = () => run(() => supabase.rpc('vendor_expense_reopen', { p_id: e.id }))

  const row = (k, v) => v ? <div style={{ display: 'flex', gap: 10, fontSize: 13 }}><span style={{ width: 92, flexShrink: 0, color: C.muted }}>{k}</span><span style={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>{v}</span></div> : null

  return (
    <Sheet title={`${e.ref} · ${e.source === 'budget' ? 'budget bill' : 'expense claim'}`} onClose={onClose} phone={phone} wide>
      {nav && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: C.muted }}>
          <span style={{ flex: 1 }}>{nav.at} of {nav.of} to verify</span>
          <Btn small onClick={nav.prev}>Previous</Btn>
          <Btn small onClick={nav.next}>Next</Btn>
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
        <Avatar name={e.name} size={38} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name}</div>
          <div style={{ fontSize: 12, color: C.muted }}>{e.trade} · sent {whenLabel(e.created_at)}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 22, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{rupee(e.counted)}</div>
          <Chip ink={st.ink} soft={st.soft}>{st.label}</Chip>
        </div>
      </div>

      {e.dup && e.status === 'submitted' && <Warn tone="amber"><b>Possible duplicate.</b> {e.dup} from this vendor has the same amount on the same day. Compare the two bills before approving.</Warn>}

      <Docs paths={e.docs} />

      {att && <Warn tone={att.tone}>{att.text}</Warn>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: '11px 12px', background: C.input, borderRadius: 10 }}>
        {row('For', cat.label)}
        {e.category === 'travel' && row('Travelled by', travelOf(e) || 'Not said')}
        {row('Paid to', e.merchant)}
        {row('Spent on', dayLabel(e.spent_on, true))}
        {row('Property', e.pid ? `${e.property || ''} (PID ${e.pid})`.trim() : 'Not for one property')}
        {e.pid && row('Goes to', e.owners?.length ? `${e.owners.join(', ')} — owns this property` : 'No owner on this property — the approvers')}
        {row('Paid from', e.source === 'budget' ? `${budget?.purpose || 'Their'} budget${budget ? ` · ${rupee(budget.balance)} left of ${rupee(budget.limit)}` : ''}` : 'Their own money — to be paid back')}
        {row('Vendor says', e.note)}
        {e.edited_by && row('Corrected', `by ${e.edited_by} · ${whenLabel(e.edited_at)}${diffs.length ? ' — ' + diffs.join('; ') : ''}`)}
        {num(e.approved_amount) > 0 && num(e.approved_amount) !== num(e.amount) && row('Claimed', `${rupee(e.amount)} — approved ${rupee(e.approved_amount)}`)}
        {e.reviewed_by && row(e.status === 'rejected' ? 'Rejected by' : 'Verified by', `${e.reviewed_by} · ${whenLabel(e.reviewed_at)}`)}
        {row('Note', e.review_note)}
        {e.status === 'paid' && row('Paid', `${dayLabel(e.paid_on, true)} · ${METHOD[e.paid_method] || e.paid_method}${e.paid_reference ? ` · ${e.paid_reference}` : ''} · by ${e.paid_by}`)}
      </div>

      {mode !== 'edit' && <PaymentLog e={e} onChanged={onChanged} />}

      {err && <Warn>{err}</Warn>}

      {mode === 'edit' && <EditBill e={e} properties={properties} today={today} onDone={() => onChanged(true)} onCancel={() => setMode('')} />}

      {e.status === 'submitted' && mode === '' && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: phone ? '1fr' : '150px 1fr', gap: 10 }}>
            <Field label="Amount to approve">
              <input value={amount} inputMode="decimal" onChange={ev => setAmount(ev.target.value.replace(/[^0-9.]/g, ''))} style={{ ...inputStyle, fontSize: 15, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }} />
            </Field>
            <Field label={changed ? 'Why is it different? (the vendor sees this)' : 'Note for the vendor (optional)'}>
              <input value={note} onChange={ev => setNote(ev.target.value)} placeholder={changed ? 'e.g. tip not covered' : ''} style={inputStyle} />
            </Field>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Btn tone="ok" onClick={approve} disabled={busy || !(amt > 0) || (changed && !note.trim())}>
              {busy ? 'Saving…' : `✓ ${e.source === 'budget' ? 'Verify' : 'Approve'} ${rupee(amt)}`}
            </Btn>
            <Btn tone="no" onClick={() => { setMode('reject'); setNote('') }} disabled={busy}>Reject…</Btn>
            {canEdit && <Btn onClick={() => setMode('edit')} disabled={busy}>Correct details</Btn>}
          </div>
          <div style={{ fontSize: 11.5, color: C.muted }}>
            {e.source === 'budget' ? 'Verifying keeps it counted against the budget. Rejecting puts the amount back in the budget.' : 'Approving moves it to To pay. Nothing is paid until you record the payment.'}
          </div>
        </>
      )}

      {e.status === 'submitted' && mode === 'reject' && (
        <>
          <Field label="Why is it rejected? The vendor sees this.">
            <textarea value={note} onChange={ev => setNote(ev.target.value)} rows={2} autoFocus placeholder="e.g. the bill is not readable — send a clearer photo" style={{ ...inputStyle, minHeight: 0, padding: '9px 10px', resize: 'vertical' }} />
          </Field>
          <div style={{ display: 'flex', gap: 8 }}>
            <Btn tone="no" onClick={reject} disabled={busy || !note.trim()}>{busy ? 'Saving…' : 'Reject this bill'}</Btn>
            <Btn onClick={() => { setMode(''); setNote('') }} disabled={busy}>Back</Btn>
          </div>
        </>
      )}

      {e.status === 'approved' && e.source === 'own' && mode === '' && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Btn tone="primary" onClick={() => onPay([e])}>Record payment of {rupee(e.counted)}</Btn>
          {canEdit && <Btn onClick={() => setMode('edit')} disabled={busy}>Correct details</Btn>}
          <Btn onClick={reopen} disabled={busy}>Undo approval</Btn>
        </div>
      )}
      {((e.status === 'approved' && e.source === 'budget') || e.status === 'rejected') && mode === '' && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canEdit && <Btn onClick={() => setMode('edit')} disabled={busy}>Correct details</Btn>}
          <Btn onClick={reopen} disabled={busy}>{e.status === 'rejected' ? 'Undo rejection' : 'Undo verification'}</Btn>
        </div>
      )}
    </Sheet>
  )
}

// ── record a payment for one vendor's approved claims ─────────────────────
function PaySheet({ items, today, phone, onClose, onPaid }) {
  const [picked, setPicked] = useState(() => new Set(items.map(i => i.id)))
  const [pay, setPay] = useState({ on: today, method: 'upi', ref: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const chosen = items.filter(i => picked.has(i.id))
  const total = chosen.reduce((t, i) => t + num(i.counted), 0)
  const v = items[0]

  async function save() {
    setBusy(true); setErr('')
    const { error } = await supabase.rpc('vendor_expense_pay', { p_ids: chosen.map(i => i.id), p_paid_on: pay.on, p_method: pay.method, p_reference: pay.ref.trim() || null })
    setBusy(false)
    if (error) { setErr(error.message); return }
    onPaid(chosen)
  }

  return (
    <Sheet title={`Pay ${v.name}`} onClose={onClose} phone={phone}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ fontSize: 28, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{rupee(total)}</span>
        <span style={{ fontSize: 12.5, color: C.muted }}>{chosen.length} of {items.length} approved claim{items.length === 1 ? '' : 's'}</span>
      </div>
      {v.upi && <div style={{ fontSize: 12.5, color: C.dim }}>UPI on file: <span style={{ fontFamily: MONO, color: C.text, userSelect: 'all' }}>{v.upi}</span></div>}
      <div style={{ border: `1px solid ${C.border}`, borderRadius: 10, overflow: 'hidden' }}>
        {items.map((i, n) => (
          <label key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 11px', borderTop: n ? `1px solid ${C.border}` : 'none', cursor: 'pointer', minHeight: 44 }}>
            <input type="checkbox" checked={picked.has(i.id)} onChange={() => setPicked(s => { const x = new Set(s); x.has(i.id) ? x.delete(i.id) : x.add(i.id); return x })} style={{ width: 17, height: 17, accentColor: '#c8963e' }} />
            <span style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
              {whatOf(i).label}{i.merchant ? ` · ${i.merchant}` : ''}
              <span style={{ display: 'block', fontSize: 11.5, color: C.muted }}>{i.ref} · {dayLabel(i.spent_on)}{i.pid ? ` · PID ${i.pid}` : ''}</span>
            </span>
            <span style={{ fontSize: 13.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{rupee(i.counted)}</span>
          </label>
        ))}
      </div>
      <PayFields v={pay} set={setPay} today={today} />
      {err && <Warn>{err}</Warn>}
      <Btn tone="primary" onClick={save} disabled={busy || chosen.length === 0 || !pay.on}>{busy ? 'Saving…' : `Mark ${rupee(total)} as paid`}</Btn>
      <div style={{ fontSize: 11.5, color: C.muted }}>This records a payment you have already made — Pulse does not move money. The vendor is notified.</div>
    </Sheet>
  )
}

// ── after a payout: is it in the property's payment log? ───────────────────
// Shown right after claims are paid (or a budget bill is verified). Every claim
// against a property is checked against that property's payments; anything
// missing can be added, bill files and all, without leaving this sheet.
function LogSheet({ items, phone, onClose, onChanged }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const missing = items.filter(i => !i.payment)
  const plain = missing.filter(i => !i.payment_match && (i.status === 'approved' || i.status === 'paid'))
  const total = plain.reduce((t, i) => t + num(i.counted), 0)

  async function addAll() {
    setBusy(true); setErr('')
    try {
      for (const i of plain) {
        const bills = await copyBillsToProperty(i.docs, i.pid)
        const { error } = await supabase.rpc('vendor_expense_log_payment', { p_id: i.id, p_bills: bills })
        if (error) throw error
      }
    } catch (x) { setErr(x.message || 'Could not add them all') }
    setBusy(false)
    onChanged(true)
  }

  return (
    <Sheet title={missing.length ? 'Add to the property’s payments?' : 'All in the property payments'} onClose={onClose} phone={phone} wide>
      <div style={{ fontSize: 13, color: C.dim, lineHeight: 1.5 }}>
        {missing.length
          ? <>{missing.length === 1 ? 'This spend is' : `${missing.length} of these are`} not in the property’s payment log yet, so {missing.length === 1 ? 'it does' : 'they do'} not count towards what the property has cost. Adding copies the amount, date, payee, what it was for and the bill files.</>
          : 'Every one of these is now counted against its property.'}
      </div>
      {items.map(i => (
        <div key={i.id} style={{ border: `1px solid ${C.border}`, borderRadius: 10, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 600 }}>
              {whatOf(i).label}{i.merchant ? ` · ${i.merchant}` : ''}
              <span style={{ display: 'block', fontSize: 11.5, fontWeight: 400, color: C.muted }}>
                {i.ref} · {i.name} · {dayLabel(i.spent_on)} · {i.property || `PID ${i.pid}`} · {(i.docs || []).length} bill file{(i.docs || []).length === 1 ? '' : 's'}
              </span>
            </span>
            <span style={{ fontSize: 14, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{rupee(i.counted)}</span>
          </div>
          <PaymentLog e={i} onChanged={onChanged} />
        </div>
      ))}
      {err && <Warn>{err}</Warn>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {plain.length > 1 && <Btn tone="primary" onClick={addAll} disabled={busy}>{busy ? 'Adding…' : `Add all ${plain.length} · ${rupee(total)}`}</Btn>}
        <Btn tone={missing.length ? undefined : 'primary'} onClick={onClose} disabled={busy}>{missing.length ? 'Not now' : 'Done'}</Btn>
      </div>
      {missing.length > 0 && <div style={{ fontSize: 11.5, color: C.muted }}>Anything left stays under “Not in property log” until it is added.</div>}
    </Sheet>
  )
}

// ── budgets ────────────────────────────────────────────────────────────────
function BudgetSheet({ kind, budget, vendors, today, phone, onClose, onChanged }) {
  // kind: 'open' · 'topup' · 'edit' · 'close'
  const restore = budget ? Math.max(num(budget.limit) - num(budget.balance), 0) : 0
  const [vendor, setVendor] = useState('')
  const [amount, setAmount] = useState(kind === 'topup' ? String(restore) : kind === 'edit' ? String(num(budget.limit)) : '5000')
  const [purpose, setPurpose] = useState(budget?.purpose || 'Travel')
  const [pay, setPay] = useState({ on: today, method: 'upi', ref: '' })
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const amt = Number(amount)
  const free = vendors.filter(v => !v.has_budget)

  async function save() {
    setBusy(true); setErr('')
    const call = kind === 'open' ? supabase.rpc('vendor_budget_open', { p_vendor: vendor, p_limit: amt, p_purpose: purpose.trim() || 'Travel', p_paid_on: pay.on, p_method: pay.method, p_reference: pay.ref.trim() || null })
      : kind === 'topup' ? supabase.rpc('vendor_budget_topup', { p_budget: budget.id, p_amount: amt, p_paid_on: pay.on, p_method: pay.method, p_reference: pay.ref.trim() || null, p_note: note.trim() || null })
      : kind === 'edit' ? supabase.rpc('vendor_budget_update', { p_budget: budget.id, p_limit: amt, p_purpose: purpose.trim() || null })
      : supabase.rpc('vendor_budget_close', { p_budget: budget.id, p_note: note.trim() || null })
    const { error } = await call
    setBusy(false)
    if (error) { setErr(error.message); return }
    onChanged()
  }

  const title = kind === 'open' ? 'Give a vendor a budget' : kind === 'topup' ? `Top up · ${budget.name}` : kind === 'edit' ? `Change budget · ${budget.name}` : `Close budget · ${budget.name}`
  const after = kind === 'topup' ? num(budget.balance) + (amt || 0) : 0

  return (
    <Sheet title={title} onClose={onClose} phone={phone}>
      {kind === 'open' && (
        <>
          <Field label="Vendor">
            <Select label="Vendor" value={vendor} onChange={setVendor} options={[['', 'Choose a vendor…'], ...free.map(v => [v.id, `${v.name} · ${v.trade}`])]} />
          </Field>
          {free.length === 0 && <Warn tone="info">Every active vendor already has a running budget.</Warn>}
        </>
      )}
      {kind !== 'close' && (
        <div style={{ display: 'grid', gridTemplateColumns: kind === 'topup' ? '1fr' : '1fr 1fr', gap: 10 }}>
          <Field label={kind === 'topup' ? 'Amount paid to the vendor' : 'Budget amount'} hint={kind === 'edit' ? 'The level each top-up restores to' : undefined}>
            <input value={amount} inputMode="decimal" onChange={e => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} style={{ ...inputStyle, fontSize: 15, fontWeight: 600 }} />
          </Field>
          {kind !== 'topup' && (
            <Field label="What it is for"><input value={purpose} maxLength={40} onChange={e => setPurpose(e.target.value)} placeholder="Travel" style={inputStyle} /></Field>
          )}
        </div>
      )}
      {kind === 'topup' && (
        <Warn tone={after > num(budget.limit) ? 'amber' : 'info'}>
          {rupee(budget.balance)} left now → <b>{rupee(after)}</b> after this.
          {amt === restore ? ` Restores the full ${rupee(budget.limit)}.` : after > num(budget.limit) ? ` That is more than the ${rupee(budget.limit)} budget.` : ` ${rupee(restore)} would restore the full ${rupee(budget.limit)}.`}
          {num(budget.pending) > 0 && ` ${rupee(budget.pending)} of bills are still to be verified.`}
        </Warn>
      )}
      {(kind === 'open' || kind === 'topup') && <PayFields v={pay} set={setPay} today={today} />}
      {kind === 'open' && <div style={{ fontSize: 11.5, color: C.muted }}>Opening the budget records that {amt > 0 ? rupee(amt) : 'the amount'} was paid to the vendor. They file each bill against it from the Claims tab in their app.</div>}
      {kind === 'close' && (
        <>
          <Warn tone={num(budget.balance) === 0 ? 'ok' : 'amber'}>
            {num(budget.balance) > 0 ? <>The vendor still holds <b>{rupee(budget.balance)}</b> of this budget. Collect it back or adjust it against pay, then close.</>
              : num(budget.balance) < 0 ? <>The vendor is owed <b>{rupee(-num(budget.balance))}</b> — they spent more than the budget. Pay that, then close.</>
              : <>The budget is fully accounted for.</>}
          </Warn>
          <Field label="Note (optional)"><input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. balance returned in cash" style={inputStyle} /></Field>
        </>
      )}
      {kind === 'topup' && <Field label="Note (optional)"><input value={note} onChange={e => setNote(e.target.value)} style={inputStyle} /></Field>}
      {err && <Warn>{err}</Warn>}
      <Btn tone={kind === 'close' ? 'no' : 'primary'} onClick={save}
        disabled={busy || (kind === 'open' && !vendor) || (kind !== 'close' && !(amt > 0)) || ((kind === 'open' || kind === 'topup') && !pay.on)}>
        {busy ? 'Saving…' : kind === 'open' ? `Open budget · ${rupee(amt)} paid` : kind === 'topup' ? `Record top-up of ${rupee(amt)}` : kind === 'edit' ? 'Save' : 'Close this budget'}
      </Btn>
    </Sheet>
  )
}

// One budget, as a row that opens to its history. A row scales to twenty
// budgets; a grid of cards did not, and one card alone looked lost on a desk.
function BudgetRow({ b, bills, phone, onAct, onOpenBill }) {
  const [open, setOpen] = useState(false)
  const tone = budgetTone(b)
  const ink = !b.active ? M.grey : tone === 'out' ? M.red : tone === 'low' ? M.amber : M.green
  const restore = Math.max(num(b.limit) - num(b.balance), 0)
  // one timeline: money in (top-ups) and money out (bills), newest first
  const history = useMemo(() => [
    ...(b.topups || []).map(t => ({ k: 't' + t.id, at: t.paid_on, kind: 'in', amount: t.amount, text: `${t.note === 'Budget opened' ? 'Budget opened' : 'Topped up'} · ${METHOD[t.method] || t.method}${t.reference ? ` · ${t.reference}` : ''}${t.by ? ` · ${t.by}` : ''}` })),
    ...bills.map(e => ({ k: 'e' + e.id, at: e.spent_on, kind: 'out', amount: e.counted, e, text: `${whatOf(e).label}${e.merchant ? ` · ${e.merchant}` : ''}` })),
  ].sort((x, y) => String(y.at).localeCompare(String(x.at))), [b.topups, bills])
  const state = !b.active ? 'Closed' : tone === 'out' ? 'Used up' : tone === 'low' ? 'Running low' : ''

  return (
    <div style={{ borderTop: `1px solid ${C.border}`, opacity: b.active ? 1 : 0.7 }}>
      <div style={{ display: 'grid', gridTemplateColumns: phone ? '1fr' : 'minmax(180px,1.1fr) minmax(220px,1.5fr) auto', gap: phone ? 10 : 20, alignItems: 'center', padding: '14px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <Avatar name={b.name} size={32} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</div>
            <div style={{ fontSize: 12, color: C.muted }}>{b.purpose} · round {b.cycle}{b.last_topup ? ` · last paid ${dayLabel(b.last_topup.paid_on).replace(/^\w+ /, '')}` : ''}</div>
          </div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 18, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{rupee(b.balance)}</span>
            <span style={{ fontSize: 12.5, color: C.muted }}>left of {rupee(b.limit)}</span>
            {state && <span style={{ marginLeft: 'auto' }}><Dot ink={ink}>{state}</Dot></span>}
          </div>
          <div title={`${rupee(b.used)} used of ${rupee(b.limit)}`} style={{ height: 6, borderRadius: 3, background: C.input, overflow: 'hidden', margin: '7px 0 6px' }}>
            <div style={{ width: `${(1 - budgetUse(b)) * 100}%`, height: '100%', background: ink, borderRadius: 3 }} />
          </div>
          <div style={{ fontSize: 12, color: C.muted }}>
            {rupee(b.used)} used this round{num(b.pending) > 0 ? <> · <span style={{ color: C.dim }}>{rupee(b.pending)} still to verify</span></> : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: phone ? 'flex-start' : 'flex-end' }}>
          {b.active && restore > 0 && <Btn tone={tone === 'ok' ? undefined : 'primary'} small onClick={() => onAct('topup', b)}>Top up {rupee(restore)}</Btn>}
          <Btn small onClick={() => setOpen(o => !o)}>{open ? 'Hide' : `History · ${history.length}`}</Btn>
        </div>
      </div>
      {open && (
        <div style={{ padding: '0 16px 14px' }}>
          <div style={{ border: `1px solid ${C.border}`, borderRadius: 10, overflow: 'hidden' }}>
            {history.length === 0 && <div style={{ padding: 12, fontSize: 12.5, color: C.muted }}>Nothing yet.</div>}
            {history.map((h, n) => {
              const st = h.e ? statusOf(h.e) : null
              const dead = h.e && h.e.status === 'rejected'
              return (
                <button key={h.k} type="button" className={h.e ? 'xp-row' : undefined} onClick={() => h.e && onOpenBill(h.e)} disabled={!h.e}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', padding: '8px 12px', minHeight: 40, background: 'none', border: 'none', borderTop: n ? `1px solid ${C.border}` : 'none', color: C.text, cursor: h.e ? 'pointer' : 'default', fontFamily: F }}>
                  <span style={{ width: 52, flexShrink: 0, fontSize: 12, color: C.muted }}>{dayLabel(h.at).replace(/^\w+ /, '')}</span>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.text}</span>
                  {st && st.key !== 'approved' && <Dot ink={st.ink}>{st.label}</Dot>}
                  <span style={{ width: 76, textAlign: 'right', fontSize: 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: h.kind === 'in' ? M.green : C.text, textDecoration: dead ? 'line-through' : 'none' }}>{h.kind === 'in' ? '+' : '−'}{rupee(h.amount)}</span>
                </button>
              )
            })}
          </div>
          {b.active && (
            <div style={{ display: 'flex', gap: 14, marginTop: 9, fontSize: 12.5 }}>
              <span style={{ color: C.muted }}>{rupee(b.funded)} given in all</span>
              <LinkBtn onClick={() => onAct('edit', b)}>Change amount or purpose</LinkBtn>
              <LinkBtn onClick={() => onAct('close', b)}>Close budget</LinkBtn>
            </div>
          )}
          {!b.active && b.close_note && <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>{b.close_note}</div>}
        </div>
      )}
    </div>
  )
}

// ── small pieces for the page itself ───────────────────────────────────────
// Status as a dot and a word. Filled chips on every row made the list shout.
function Dot({ ink, children }) {
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: C.dim, whiteSpace: 'nowrap' }}><span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: '50%', background: ink, flexShrink: 0 }} />{children}</span>
}
function LinkBtn({ onClick, children }) {
  return <button type="button" onClick={onClick} style={{ background: 'none', border: 'none', padding: 0, color: C.accent, cursor: 'pointer', fontSize: 'inherit', fontFamily: F }}>{children}</button>
}
function SectionHead({ title, count, amount, right }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', padding: '13px 16px' }}>
      <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{title}</h2>
      {count != null && <span style={{ fontSize: 13, color: C.muted }}>{count}{amount != null ? ` · ${rupee(amount)}` : ''}</span>}
      {right && <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>{right}</span>}
    </div>
  )
}
const card = { background: C.panel, border: `1px solid ${C.border}`, borderRadius: 12, minWidth: 0, overflow: 'hidden' }
const short = (day) => dayLabel(day).replace(/^\w+ /, '')

// What on a bill needs a second look before it is approved. Nothing else earns
// a mark on the row.
function flagsOf(e) {
  if (e.status !== 'submitted') return []
  const out = []
  if (e.dup) out.push({ ink: M.amber, text: `Same amount and day as ${e.dup}` })
  if (!(e.docs || []).length) out.push({ ink: M.amber, text: 'No bill attached' })
  const a = e.att
  if (a && e.pid) {
    if (a.on_leave) out.push({ ink: M.red, text: 'On leave that day' })
    else if (a.state === 'other') out.push({ ink: M.red, text: 'Was not at this property' })
    else if (a.state === 'none') out.push({ ink: M.amber, text: 'No attendance that day' })
    else if (a.state === 'match') out.push({ ink: M.green, text: 'Was at the property' })
  }
  return out
}
const Flags = ({ e }) => {
  const f = flagsOf(e)
  if (!f.length) return null
  return <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>{f.map(x => <Dot key={x.text} ink={x.ink}>{x.text}</Dot>)}</span>
}

// ── periods ────────────────────────────────────────────────────────────────
const PERIODS = [['all', 'All time'], ['month', 'This month'], ['last', 'Last month'], ['3m', 'Last 3 months'], ['12m', 'Last 12 months']]
function monthStart(today, back) {
  const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() - back)
  return d.toISOString().slice(0, 10)
}
function periodRange(p, today) {
  if (p === 'month') return [monthStart(today, 0), today]
  if (p === 'last') { const end = new Date(`${monthStart(today, 0)}T00:00:00Z`); end.setUTCDate(0); return [monthStart(today, 1), end.toISOString().slice(0, 10)] }
  if (p === '3m') return [monthStart(today, 2), today]
  if (p === '12m') return [monthStart(today, 11), today]
  return ['0000-00-00', '9999-12-31']
}
const monthName = (ym) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short' })

// ── which bills ────────────────────────────────────────────────────────────
const STATUSES = [['', 'Any status'], ['verify', 'To verify'], ['pay', 'To pay'], ['done', 'Settled'], ['rejected', 'Rejected'], ['unlogged', 'Not in property log']]
// verified spend on a property that the property's payment log does not show yet
const unlogged = (e) => !!e.pid && !e.payment && (e.status === 'approved' || e.status === 'paid')
const inStatus = (e, s) => !s ? true
  : s === 'verify' ? e.status === 'submitted'
  : s === 'pay' ? (e.status === 'approved' && e.source === 'own')
  : s === 'unlogged' ? unlogged(e)
  : s === 'done' ? (e.status === 'paid' || (e.status === 'approved' && e.source === 'budget'))
  : e.status === 'rejected'
const counted = (e) => e.status === 'approved' || e.status === 'paid'

// ── spend: ranked bars ─────────────────────────────────────────────────────
// One measure, one hue. The value is written beside every bar, so the bar only
// has to show proportion.
function BarList({ title, rows, total, onPick, empty }) {
  const top = rows.slice(0, 7)
  const rest = rows.slice(7)
  const shown = rest.length ? [...top, { key: '__rest', label: `${rest.length} more`, value: rest.reduce((t, r) => t + r.value, 0), n: rest.reduce((t, r) => t + r.n, 0), rest: true }] : top
  const max = Math.max(1, ...shown.map(r => r.value))
  return (
    <section style={{ ...card, padding: '14px 16px' }}>
      <h3 style={{ margin: '0 0 10px', fontSize: 13.5, fontWeight: 600 }}>{title}</h3>
      {shown.length === 0 && <div style={{ fontSize: 12.5, color: C.muted }}>{empty}</div>}
      {shown.map(r => (
        <button key={r.key} type="button" className={r.rest ? undefined : 'xp-row'} disabled={r.rest || !onPick} onClick={() => onPick(r)}
          title={`${r.label}: ${rupee(r.value)} · ${r.n} bill${r.n === 1 ? '' : 's'} · ${Math.round(r.value / Math.max(total, 1) * 100)}% of the total`}
          style={{ display: 'block', width: 'calc(100% + 16px)', margin: '0 -8px', padding: '6px 8px', background: 'none', border: 'none', borderRadius: 8, textAlign: 'left', color: C.text, cursor: r.rest || !onPick ? 'default' : 'pointer', fontFamily: F }}>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ flex: 1, minWidth: 0, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: r.rest ? C.muted : C.text }}>{r.label}</span>
            <span style={{ fontSize: 12, color: C.muted }}>{r.n}</span>
            <span style={{ width: 70, textAlign: 'right', fontSize: 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{rupee(r.value)}</span>
          </span>
          <span style={{ display: 'block', height: 5, marginTop: 5, borderRadius: 3, background: C.input }}>
            <span style={{ display: 'block', height: '100%', width: `${Math.max(2, r.value / max * 100)}%`, borderRadius: 3, background: r.rest ? C.muted : 'var(--viz-1, #7f93b8)' }} />
          </span>
        </button>
      ))}
    </section>
  )
}

function groupSum(list, keyOf, labelOf) {
  const m = new Map()
  for (const e of list) {
    const k = keyOf(e)
    const g = m.get(k) || { key: k, label: labelOf(e), value: 0, n: 0 }
    g.value += num(e.counted); g.n++
    m.set(k, g)
  }
  return [...m.values()].sort((a, b) => b.value - a.value)
}

function SpendView({ all, today, phone, period, setPeriod, onDrill }) {
  const [from, to] = periodRange(period, today)
  const list = useMemo(() => all.filter(e => counted(e) && e.spent_on >= from && e.spent_on <= to), [all, from, to])
  const total = list.reduce((t, e) => t + num(e.counted), 0)
  const own = list.filter(e => e.source === 'own')
  const ownTotal = own.reduce((t, e) => t + num(e.counted), 0)
  const owed = own.filter(e => e.status === 'approved').reduce((t, e) => t + num(e.counted), 0)
  const budgetTotal = total - ownTotal
  // the last six months, whatever period is chosen: the trend is its own question
  const months = useMemo(() => {
    const keys = [5, 4, 3, 2, 1, 0].map(b => monthStart(today, b).slice(0, 7))
    const sums = Object.fromEntries(keys.map(k => [k, 0]))
    for (const e of all) { const k = String(e.spent_on).slice(0, 7); if (counted(e) && k in sums) sums[k] += num(e.counted) }
    return keys.map(k => ({ k, v: sums[k] }))
  }, [all, today])
  const peak = Math.max(1, ...months.map(m => m.v))
  const label = PERIODS.find(p => p[0] === period)[1].toLowerCase()

  const fig = (name, value, sub) => (
    <div style={{ flex: '1 1 170px', minWidth: 0 }}>
      <div style={{ fontSize: 12.5, color: C.muted }}>{name}</div>
      <div style={{ fontSize: 22, fontWeight: 700, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>{sub}</div>
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 200, fontSize: 12.5, color: C.muted }}>Verified bills, by the day the money was spent. Bills still to verify and rejected bills are left out.</div>
        <Select label="Period" value={period} onChange={setPeriod} options={PERIODS} />
      </div>

      <section style={{ ...card, padding: 16, display: 'grid', gridTemplateColumns: phone ? '1fr' : 'minmax(0,1.5fr) minmax(0,1fr)', gap: 20 }}>
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignContent: 'flex-start' }}>
          {fig(`Spent, ${label}`, rupee(total), `${list.length} bill${list.length === 1 ? '' : 's'}${list.length ? ` · ${rupee(total / list.length)} on average` : ''}`)}
          {fig('From vendors’ own money', rupee(ownTotal), owed > 0 ? `${rupee(owed)} still to pay back` : ownTotal > 0 ? 'All paid back' : 'None')}
          {fig('From budgets', rupee(budgetTotal), total > 0 ? `${Math.round(budgetTotal / total * 100)}% of the spend` : 'None')}
        </div>
        <div>
          <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 8 }}>Last 6 months</div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, height: 96 }}>
            {months.map(m => (
              <div key={m.k} title={`${monthName(m.k)}: ${rupee(m.v)}`} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%' }}>
                <span style={{ fontSize: 11, color: C.dim, marginBottom: 3, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{m.v ? rupee(m.v) : ''}</span>
                <span style={{ width: '100%', maxWidth: 30, height: `${m.v ? Math.max(4, m.v / peak * 62) : 1}px`, borderRadius: '4px 4px 0 0', background: m.v ? 'var(--viz-1, #7f93b8)' : C.border }} />
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, borderTop: `1px solid ${C.border}`, paddingTop: 4 }}>
            {months.map(m => <span key={m.k} style={{ flex: 1, textAlign: 'center', fontSize: 11.5, color: C.muted }}>{monthName(m.k)}</span>)}
          </div>
        </div>
      </section>

      {list.length === 0
        ? <section style={card}><Empty title={`No verified bills ${label === 'all time' ? 'yet' : `in ${label}`}`}>Choose a longer period, or check To do for bills waiting to be verified.</Empty></section>
        : (
          <div style={{ display: 'grid', gridTemplateColumns: phone ? '1fr' : 'repeat(3, minmax(0, 1fr))', gap: 14, alignItems: 'start' }}>
            <BarList title="What it went on" total={total} rows={groupSum(list, e => whatOf(e).label, e => whatOf(e).label)} onPick={r => onDrill({ what: r.key })} />
            <BarList title="Who spent it" total={total} rows={groupSum(list, e => e.vendor_id, e => e.name)} onPick={r => onDrill({ vendor: r.key })} />
            <BarList title="Which property" total={total} rows={groupSum(list, e => e.pid || '', e => e.pid ? `${/^\d+$/.test(e.pid) ? 'PID ' : ''}${e.pid}${e.property ? ` · ${e.property}` : ''}` : 'Not for one property')} onPick={r => r.key ? onDrill({ pid: r.key }) : null} />
          </div>
        )}
      {list.length > 0 && <div style={{ fontSize: 12, color: C.muted }}>Click a row to see those bills.</div>}
    </div>
  )
}

// ── the tab ────────────────────────────────────────────────────────────────
const VIEWS = ['todo', 'bills', 'budgets', 'spend']

function toCsv(list) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const head = ['Bill no.', 'Spent on', 'Vendor', 'For', 'Vehicle', 'People', 'Paid to', 'PID', 'Property', 'Paid from', 'Status', 'Amount', 'Paid on', 'In property log']
  const rows = list.map(e => [e.ref, e.spent_on, e.name, whatOf(e).label, e.category === 'travel' ? VEHICLE[e.vehicle] : '', e.category === 'travel' ? e.people : '', e.merchant, e.pid, e.property, e.source === 'budget' ? 'Budget' : 'Own money', statusOf(e).label, num(e.counted), e.paid_on, e.pid ? (e.payment ? 'Yes' : 'No') : ''])
  return [head, ...rows].map(r => r.map(cell).join(',')).join('\n')
}

export default function ExpensesTab() {
  const phone = useIsMobile(760)
  const [params, setParams] = useSearchParams()
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [period, setPeriod] = useState('all')
  const [vendor, setVendor] = useState('')
  const [what, setWhat] = useState('')
  const [source, setSource] = useState('')
  const [mine, setMine] = useState(false)
  const [pidF, setPidF] = useState('')               // one property, set by clicking it in Spend
  const [more, setMore] = useState(false)
  const [sort, setSort] = useState({ key: 'date', dir: -1 })
  const [spendPeriod, setSpendPeriod] = useState('month')
  const [paying, setPaying] = useState(null)
  const [logging, setLogging] = useState(null)       // ids of claims to check against the property log
  const [budgetAct, setBudgetAct] = useState(null)   // { kind, budget }
  const [showClosed, setShowClosed] = useState(false)

  const view = VIEWS.includes(params.get('view')) ? params.get('view') : 'todo'
  const openId = params.get('exp')
  const setParam = useCallback((patch) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) { if (v == null || v === '') next.delete(k); else next.set(k, v) }
    setParams(next, { replace: true })
  }, [params, setParams])
  const go = (v) => setParam({ view: v === 'todo' ? null : v })

  const fetchBoard = useCallback(() => supabase.rpc('vendor_expense_board'), [])
  const apply = useCallback(({ data: d, error }) => { if (error) setErr(error.message); else { setErr(''); setData(d) } }, [])
  const reload = useCallback(() => fetchBoard().then(apply), [fetchBoard, apply])
  useEffect(() => {
    let alive = true
    fetchBoard().then(r => { if (alive) apply(r) })
    // a bill filed from a phone should show without a manual refresh
    const onFocus = () => fetchBoard().then(r => { if (alive) apply(r) })
    window.addEventListener('focus', onFocus)
    const timer = setInterval(onFocus, 60000)
    return () => { alive = false; window.removeEventListener('focus', onFocus); clearInterval(timer) }
  }, [fetchBoard, apply])

  const all = useMemo(() => data?.expenses || [], [data])
  const budgets = useMemo(() => data?.budgets || [], [data])
  const today = data?.today || todayIST()
  const budgetById = useMemo(() => Object.fromEntries(budgets.map(b => [b.id, b])), [budgets])

  // ── what is waiting ──
  // Oldest first: the bill that has waited longest is the next one to do.
  const toVerify = useMemo(() => all.filter(e => e.status === 'submitted').sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))), [all])
  const payGroups = useMemo(() => {
    const m = new Map()
    for (const e of all) if (e.status === 'approved' && e.source === 'own') { if (!m.has(e.vendor_id)) m.set(e.vendor_id, []); m.get(e.vendor_id).push(e) }
    return [...m.values()].sort((a, b) => b.reduce((t, e) => t + num(e.counted), 0) - a.reduce((t, e) => t + num(e.counted), 0))
  }, [all])
  const notLogged = useMemo(() => all.filter(unlogged), [all])
  const running = budgets.filter(b => b.active).sort((a, b) => num(a.balance) / (num(a.limit) || 1) - num(b.balance) / (num(b.limit) || 1))
  const needTop = running.filter(b => budgetTone(b) !== 'ok')
  const verifyAmt = toVerify.reduce((t, e) => t + num(e.amount), 0)
  const payAmt = payGroups.flat().reduce((t, e) => t + num(e.counted), 0)
  const mineCount = toVerify.filter(e => e.mine).length
  const todoCount = toVerify.length + payGroups.length + needTop.length

  // ── all bills ──
  const [from, to] = periodRange(period, today)
  const list = useMemo(() => {
    const term = q.trim().toLowerCase()
    const out = all.filter(e => inStatus(e, status)
      && e.spent_on >= from && e.spent_on <= to
      && (!vendor || e.vendor_id === vendor)
      && (!what || whatOf(e).label === what)
      && (!source || e.source === source)
      && (!mine || e.mine)
      && (!pidF || e.pid === pidF)
      && (!term || [e.name, e.ref, e.merchant, e.pid, e.property, e.note, e.trade, whatOf(e).label].some(x => String(x || '').toLowerCase().includes(term))))
    const val = sort.key === 'amount' ? (e) => num(e.counted) : sort.key === 'vendor' ? (e) => String(e.name || '').toLowerCase() : (e) => `${e.spent_on} ${e.created_at}`
    return out.sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir })
  }, [all, status, from, to, q, vendor, what, source, mine, pidF, sort])
  const listTotal = list.reduce((t, e) => t + (e.status === 'rejected' ? 0 : num(e.counted)), 0)
  const vendorOptions = useMemo(() => {
    const seen = new Map()
    for (const e of all) seen.set(e.vendor_id, e.name)
    return [['', 'All vendors'], ...[...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]))]
  }, [all])
  const whatOptions = useMemo(() => [['', 'Any kind'], ...[...new Set(all.map(e => whatOf(e).label))].sort().map(l => [l, l])], [all])
  const extra = (what ? 1 : 0) + (source ? 1 : 0) + (mine ? 1 : 0)
  const filtered = q || status || vendor || extra || pidF || period !== 'all'
  const clear = () => { setQ(''); setStatus(''); setVendor(''); setWhat(''); setSource(''); setMine(false); setPidF(''); setPeriod('all') }
  const showBills = (f) => { clear(); if (f.status) setStatus(f.status); if (f.vendor) setVendor(f.vendor); if (f.what) { setWhat(f.what); setMore(true) } if (f.pid) setPidF(f.pid); if (f.period) setPeriod(f.period); go('bills') }

  const opened = openId ? all.find(e => e.id === openId) : null
  const at = opened ? toVerify.findIndex(e => e.id === opened.id) : -1

  // once money has moved (or a budget bill is verified), check the property's payment log
  const askLog = (items) => {
    const ids = items.filter(i => i.pid && !i.payment).map(i => i.id)
    setPaying(null); setParam({ exp: null }); setLogging(ids.length ? ids : null); reload()
  }
  const logItems = logging ? logging.map(id => all.find(e => e.id === id)).filter(Boolean) : []
  // keepOpen: a correction or a payment-log step leaves the bill on screen.
  // Deciding a bill that was waiting moves straight to the next one waiting.
  const changed = (keepOpen) => {
    setPaying(null); setBudgetAct(null)
    if (keepOpen !== true) setParam({ exp: at >= 0 && toVerify.length > 1 ? toVerify[(at + 1) % toVerify.length].id : null })
    reload()
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([toCsv(list)], { type: 'text/csv' }))
    const a = document.createElement('a'); a.href = url; a.download = `vendor-bills-${today}.csv`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  if (err && !data) return <Warn>{err}</Warn>
  if (!data) return <div aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 1180, margin: '0 auto' }}>{[40, 300].map((h, i) => <div key={i} style={{ height: h, borderRadius: 12, background: C.panel, opacity: 0.6 }} />)}</div>

  const open = (e) => setParam({ exp: e.id })
  const rowBtn = { display: 'grid', alignItems: 'center', gap: 14, width: '100%', textAlign: 'left', padding: '11px 16px', minHeight: 54, background: 'none', border: 'none', borderTop: `1px solid ${C.border}`, color: C.text, cursor: 'pointer', fontFamily: F }
  const two = (a, b) => <span style={{ minWidth: 0 }}><span style={{ display: 'block', fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a}</span>{b && <span style={{ display: 'block', fontSize: 12, color: C.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b}</span>}</span>
  const whatLine = (e) => `${whatOf(e).label}${e.merchant ? ` · ${e.merchant}` : ''}`
  const whereLine = (e) => e.pid ? (e.property || `PID ${e.pid}`) : 'No property'
  const pidTag = (e) => e.property ? (/^\d+$/.test(e.pid) ? `PID ${e.pid}` : e.pid) : ''
  const amount = (e, sub) => (
    <span style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
      <span style={{ display: 'block', fontSize: 14.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', textDecoration: e.status === 'rejected' ? 'line-through' : 'none', color: e.status === 'rejected' ? C.muted : C.text }}>{rupee(e.counted)}</span>
      {sub && <span style={{ display: 'block', fontSize: 12, color: C.muted }}>{sub}</span>}
    </span>
  )
  // a phone row: who and how much, then what, when and where
  const phoneRow = (e, right) => (
    <button key={e.id} type="button" className="xp-row" onClick={() => open(e)} style={{ ...rowBtn, gridTemplateColumns: 'minmax(0,1fr) auto' }}>
      <span style={{ minWidth: 0 }}>
        {two(<b style={{ fontWeight: 600 }}>{e.name}</b>, `${whatLine(e)} · ${short(e.spent_on)} · ${whereLine(e)}`)}
        {flagsOf(e).length > 0 && <span style={{ display: 'block', marginTop: 4 }}><Flags e={e} /></span>}
      </span>
      {amount(e, right)}
    </button>
  )
  const st = (e) => { const s = statusOf(e); return <Dot ink={s.ink}>{s.label}</Dot> }
  const th = (label, key, align) => {
    const on = key && sort.key === key
    return (
      <span key={label} style={{ textAlign: align || 'left' }}>
        {key ? <button type="button" onClick={() => setSort(s => ({ key, dir: s.key === key ? -s.dir : key === 'vendor' ? 1 : -1 }))} aria-label={`Sort by ${label}`}
          style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: on ? C.text : 'inherit', cursor: 'pointer' }}>{label}{on ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</button> : label}
      </span>
    )
  }
  const VERIFY_COLS = 'minmax(130px,1fr) minmax(150px,1.3fr) minmax(130px,1.1fr) minmax(150px,1.1fr) 92px'
  const BILL_COLS = '78px minmax(130px,1fr) minmax(150px,1.3fr) minmax(130px,1.1fr) 112px 92px'
  const headRow = { display: 'grid', gap: 14, padding: '9px 16px', fontSize: 12, color: C.muted, borderTop: `1px solid ${C.border}`, background: 'var(--hi-faint, rgba(255,255,255,.03))' }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, fontFamily: F, color: C.text, maxWidth: 1180, margin: '0 auto' }}>
      <style>{`.xp-row:hover{background:var(--hi-faint, rgba(255,255,255,.04)) !important}.xp-row:focus-visible,.xp-tab:focus-visible{outline:2px solid var(--accent,#c8963e);outline-offset:-2px}`}</style>
      {err && <Warn>{err}</Warn>}

      {/* one row of navigation, and the counts live on it */}
      <div role="tablist" style={{ display: 'flex', gap: phone ? 18 : 26, borderBottom: `1px solid ${C.border}`, overflowX: 'auto' }}>
        {[['todo', 'To do', todoCount], ['bills', 'All bills', null], ['budgets', 'Budgets', running.length], ['spend', 'Spend', null]].map(([k, l, n]) => (
          <button key={k} role="tab" aria-selected={view === k} type="button" className="xp-tab" onClick={() => go(k)}
            style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 7, minHeight: 42, padding: '0 2px', background: 'none', border: 'none', borderBottom: `2px solid ${view === k ? C.accent : 'transparent'}`, marginBottom: -1, color: view === k ? C.text : C.dim, fontWeight: 600, fontSize: 14, cursor: 'pointer', fontFamily: F }}>
            {l}
            {n ? <span style={{ fontSize: 12, fontWeight: 600, color: k === 'todo' ? 'var(--on-accent, #1a1408)' : C.dim, background: k === 'todo' ? C.accent : C.input, borderRadius: 9, padding: '1px 7px', fontVariantNumeric: 'tabular-nums' }}>{n}</span> : null}
          </button>
        ))}
      </div>

      {/* ── To do ── */}
      {view === 'todo' && (
        <div style={{ display: 'grid', gridTemplateColumns: phone ? '1fr' : 'minmax(0,1fr) 300px', gap: 16, alignItems: 'start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
            <section style={card}>
              <SectionHead title="Verify" count={toVerify.length ? `${toVerify.length} bill${toVerify.length === 1 ? '' : 's'}` : null} amount={toVerify.length ? verifyAmt : null}
                right={mineCount > 0 && mineCount < toVerify.length ? <span style={{ fontSize: 12.5, color: C.muted }}>{mineCount} on your properties</span> : null} />
              {toVerify.length === 0 && <div style={{ padding: '0 16px 16px', fontSize: 13, color: C.muted }}>Nothing to verify. A bill a vendor sends from their app shows here.</div>}
              {toVerify.length > 0 && !phone && <div style={{ ...headRow, gridTemplateColumns: VERIFY_COLS }}><span>Vendor</span><span>For</span><span>Property</span><span>Check</span><span style={{ textAlign: 'right' }}>Amount</span></div>}
              {toVerify.map(e => phone ? phoneRow(e, whenLabel(e.created_at)) : (
                <button key={e.id} type="button" className="xp-row" onClick={() => open(e)} style={{ ...rowBtn, gridTemplateColumns: VERIFY_COLS }}>
                  {two(<b style={{ fontWeight: 600 }}>{e.name}</b>, e.source === 'budget' ? 'From their budget' : 'Own money')}
                  {two(whatLine(e), [travelOf(e), short(e.spent_on), e.ref].filter(Boolean).join(' · '))}
                  {two(whereLine(e), e.pid ? `${pidTag(e)}${e.mine ? ' · yours to check' : e.owners?.length ? ` · owner ${e.owners.join(', ')}` : ''}` : '')}
                  <Flags e={e} />
                  {amount(e, whenLabel(e.created_at))}
                </button>
              ))}
            </section>

            <section style={card}>
              <SectionHead title="Pay back" count={payGroups.length ? `${payGroups.length} vendor${payGroups.length === 1 ? '' : 's'}` : null} amount={payGroups.length ? payAmt : null} />
              {payGroups.length === 0 && <div style={{ padding: '0 16px 16px', fontSize: 13, color: C.muted }}>Nothing owed. Approved claims a vendor paid for themselves wait here.</div>}
              {payGroups.map(g => {
                const total = g.reduce((t, e) => t + num(e.counted), 0)
                return (
                  <div key={g[0].vendor_id} style={{ borderTop: `1px solid ${C.border}`, padding: '12px 16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 11, flexWrap: 'wrap' }}>
                      <Avatar name={g[0].name} size={32} />
                      <span style={{ flex: 1, minWidth: 120 }}>
                        <span style={{ display: 'block', fontSize: 14, fontWeight: 600 }}>{g[0].name}</span>
                        <span style={{ fontSize: 12, color: C.muted }}>{g[0].upi ? <>UPI <span style={{ fontFamily: MONO, userSelect: 'all', color: C.dim }}>{g[0].upi}</span></> : 'No UPI on file'}</span>
                      </span>
                      <span style={{ fontSize: 17, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{rupee(total)}</span>
                      <Btn tone="primary" onClick={() => setPaying(g)}>Record payment</Btn>
                    </div>
                    <div style={{ marginTop: 8, paddingLeft: phone ? 0 : 43 }}>
                      {g.map(e => (
                        <button key={e.id} type="button" className="xp-row" onClick={() => open(e)}
                          style={{ display: 'flex', gap: 10, alignItems: 'baseline', width: '100%', textAlign: 'left', padding: '5px 8px', margin: '0 -8px', background: 'none', border: 'none', borderRadius: 7, color: C.dim, cursor: 'pointer', fontFamily: F, fontSize: 12.5 }}>
                          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{whatLine(e)} · {short(e.spent_on)} · {whereLine(e)}</span>
                          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{rupee(e.counted)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </section>
          </div>

          {/* the rail: money this month, budgets, and the one housekeeping job */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
            <section style={{ ...card, padding: 16 }}>
              <div style={{ fontSize: 12.5, color: C.muted }}>Paid out this month</div>
              <div style={{ fontSize: 26, fontWeight: 700, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>{rupee(num(data.paid_this_month) + num(data.topups_this_month))}</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 10, fontSize: 13 }}>
                {[['Claims paid back', data.paid_this_month], ['Budgets funded', data.topups_this_month]].map(([l, v]) => (
                  <div key={l} style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}><span style={{ color: C.dim }}>{l}</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{rupee(v)}</span></div>
                ))}
              </div>
              <div style={{ marginTop: 12, fontSize: 12.5 }}><LinkBtn onClick={() => go('spend')}>See where it went</LinkBtn></div>
            </section>

            <section style={{ ...card, padding: 16 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <h3 style={{ margin: 0, fontSize: 13.5, fontWeight: 600, flex: 1 }}>Budgets</h3>
                <span style={{ fontSize: 12.5 }}><LinkBtn onClick={() => go('budgets')}>{running.length ? 'Manage' : 'Give one'}</LinkBtn></span>
              </div>
              {running.length === 0 && <div style={{ fontSize: 12.5, color: C.muted, marginTop: 8 }}>No vendor is carrying a budget.</div>}
              {running.map(b => {
                const tone = budgetTone(b)
                const ink = tone === 'out' ? M.red : tone === 'low' ? M.amber : M.green
                const restore = Math.max(num(b.limit) - num(b.balance), 0)
                return (
                  <div key={b.id} style={{ marginTop: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13 }}>
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}><b>{rupee(b.balance)}</b> <span style={{ color: C.muted }}>of {rupee(b.limit)}</span></span>
                    </div>
                    <div style={{ height: 5, borderRadius: 3, background: C.input, overflow: 'hidden', marginTop: 5 }}><div style={{ width: `${(1 - budgetUse(b)) * 100}%`, height: '100%', background: ink, borderRadius: 3 }} /></div>
                    {tone !== 'ok' && <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 7 }}><span style={{ flex: 1 }}><Dot ink={ink}>{tone === 'out' ? 'Used up' : 'Running low'}</Dot></span><Btn small tone="primary" onClick={() => setBudgetAct({ kind: 'topup', budget: b })}>Top up {rupee(restore)}</Btn></div>}
                  </div>
                )
              })}
            </section>

            {notLogged.length > 0 && (
              <section style={{ ...card, padding: 16 }}>
                <h3 style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>Property payment logs</h3>
                <div style={{ fontSize: 12.5, color: C.dim, marginTop: 6, lineHeight: 1.5 }}>
                  {notLogged.length} verified bill{notLogged.length === 1 ? ' is' : 's are'} not in {notLogged.length === 1 ? 'its' : 'their'} property’s payment log, so {rupee(notLogged.reduce((t, e) => t + num(e.counted), 0))} is not counted against those properties.
                </div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
                  <Btn small onClick={() => setLogging(notLogged.map(e => e.id))}>Add them</Btn>
                  <span style={{ fontSize: 12.5 }}><LinkBtn onClick={() => showBills({ status: 'unlogged' })}>See the bills</LinkBtn></span>
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      {/* ── All bills ── */}
      {view === 'bills' && (
        <section style={card}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '12px 16px' }}>
            <SearchField value={q} onChange={setQ} placeholder="Vendor, bill no., shop, property…" ariaLabel="Search bills" count={list.length} total={all.length} />
            <Select label="Status" value={status} onChange={setStatus} options={STATUSES} />
            <Select label="Period" value={period} onChange={setPeriod} options={PERIODS} />
            <Select label="Vendor" value={vendor} onChange={setVendor} options={vendorOptions} style={{ maxWidth: 170 }} />
            <Btn onClick={() => setMore(m => !m)} tone={extra ? 'primary' : undefined}>{more ? 'Fewer filters' : `More filters${extra ? ` · ${extra}` : ''}`}</Btn>
            {pidF && <Btn tone="primary" onClick={() => setPidF('')} title="Show every property">{/^\d+$/.test(pidF) ? 'PID ' : ''}{pidF} ✕</Btn>}
            {filtered && <LinkBtn onClick={clear}><span style={{ fontSize: 12.5 }}>Clear</span></LinkBtn>}
          </div>
          {more && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '0 16px 12px' }}>
              <Select label="Kind" value={what} onChange={setWhat} options={whatOptions} />
              <Select label="Paid from" value={source} onChange={setSource} options={[['', 'Own money or budget'], ['own', 'Own money'], ['budget', 'Budget']]} />
              <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, color: C.dim, minHeight: 38, cursor: 'pointer' }}>
                <input type="checkbox" checked={mine} onChange={e => setMine(e.target.checked)} style={{ width: 16, height: 16, accentColor: '#c8963e' }} />On my properties
              </label>
              {phone && <Select label="Sort" value={`${sort.key}:${sort.dir}`} onChange={v => { const [key, dir] = v.split(':'); setSort({ key, dir: Number(dir) }) }} options={[['date:-1', 'Newest first'], ['date:1', 'Oldest first'], ['amount:-1', 'Amount: high to low'], ['amount:1', 'Amount: low to high'], ['vendor:1', 'Vendor A to Z']]} />}
            </div>
          )}

          {list.length === 0 && (all.length === 0
            ? <Empty title="No bills yet">Vendors send expenses from the Claims tab in their Attend app. Give a vendor a budget from Budgets to get them started.</Empty>
            : <Empty title="No bills match">Try a different search, or <LinkBtn onClick={clear}>clear the filters</LinkBtn>.</Empty>)}

          {list.length > 0 && !phone && (
            <div style={{ ...headRow, gridTemplateColumns: BILL_COLS }}>{th('Spent on', 'date')}{th('Vendor', 'vendor')}{th('For')}{th('Property')}{th('Status')}{th('Amount', 'amount', 'right')}</div>
          )}
          {list.map(e => phone ? phoneRow(e, st(e)) : (
            <button key={e.id} type="button" className="xp-row" onClick={() => open(e)} style={{ ...rowBtn, minHeight: 50, gridTemplateColumns: BILL_COLS }}>
              <span style={{ fontSize: 13, color: C.dim, whiteSpace: 'nowrap' }}>{short(e.spent_on)}</span>
              {two(<b style={{ fontWeight: 600 }}>{e.name}</b>, e.source === 'budget' ? 'From their budget' : '')}
              {two(whatLine(e), [travelOf(e), e.ref, e.edited_by ? 'corrected' : ''].filter(Boolean).join(' · '))}
              {two(whereLine(e), e.pid ? `${pidTag(e)}${unlogged(e) ? ' · not in its payment log' : ''}` : '')}
              {st(e)}
              {amount(e)}
            </button>
          ))}
          {list.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '11px 16px', borderTop: `1px solid ${C.border}`, fontSize: 13 }}>
              <span style={{ color: C.muted }}>{list.length} bill{list.length === 1 ? '' : 's'}</span>
              <span style={{ fontSize: 12.5 }}><LinkBtn onClick={download}>Download as CSV</LinkBtn></span>
              <span style={{ marginLeft: 'auto', color: C.muted }}>Total</span>
              <b style={{ fontVariantNumeric: 'tabular-nums' }}>{rupee(listTotal)}</b>
            </div>
          )}
        </section>
      )}

      {/* ── Budgets ── */}
      {view === 'budgets' && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 200, fontSize: 12.5, color: C.muted, lineHeight: 1.5 }}>
              Money a vendor carries for a purpose. Each bill they file comes off it; a top-up restores it and starts the next round.
            </div>
            <Btn tone="primary" onClick={() => setBudgetAct({ kind: 'open' })}>Give a budget</Btn>
          </div>
          <section style={card}>
            <SectionHead title="Running" count={running.length ? `${running.length} budget${running.length === 1 ? '' : 's'}` : null}
              right={running.length ? <span style={{ fontSize: 12.5, color: C.muted }}>{rupee(running.reduce((t, b) => t + Math.max(num(b.balance), 0), 0))} with vendors now</span> : null} />
            {running.length === 0 && <div style={{ padding: '0 16px 16px', fontSize: 13, color: C.muted, lineHeight: 1.5 }}>No budgets running. Give a vendor one, say ₹5,000 for travel: they file each cab or fuel bill against it from their app, and you top it up when it runs out.</div>}
            {running.map(b => (
              <BudgetRow key={b.id} b={b} phone={phone} bills={all.filter(e => e.budget_id === b.id && e.source === 'budget')}
                onAct={(kind, budget) => setBudgetAct({ kind, budget })} onOpenBill={open} />
            ))}
          </section>
          {budgets.some(b => !b.active) && (
            <div>
              <Btn small onClick={() => setShowClosed(s => !s)}>{showClosed ? 'Hide closed budgets' : `Closed budgets · ${budgets.filter(b => !b.active).length}`}</Btn>
              {showClosed && (
                <section style={{ ...card, marginTop: 10 }}>
                  {budgets.filter(b => !b.active).map(b => (
                    <BudgetRow key={b.id} b={b} phone={phone} bills={all.filter(e => e.budget_id === b.id && e.source === 'budget')} onAct={() => {}} onOpenBill={open} />
                  ))}
                </section>
              )}
            </div>
          )}
        </>
      )}

      {/* ── Spend ── */}
      {view === 'spend' && <SpendView all={all} today={today} phone={phone} period={spendPeriod} setPeriod={setSpendPeriod} onDrill={f => showBills({ ...f, period: spendPeriod })} />}

      {opened && !paying && !logging && (
        <BillSheet key={opened.id + opened.status + (opened.edited_at || '')} e={opened} budget={budgetById[opened.budget_id]} properties={data.properties || []} today={today} phone={phone}
          nav={at >= 0 && toVerify.length > 1 ? { at: at + 1, of: toVerify.length, prev: () => open(toVerify[(at - 1 + toVerify.length) % toVerify.length]), next: () => open(toVerify[(at + 1) % toVerify.length]) } : null}
          onClose={() => setParam({ exp: null })} onChanged={changed} onPay={setPaying} onLog={askLog} />
      )}
      {paying && <PaySheet items={paying} today={today} phone={phone} onClose={() => setPaying(null)} onPaid={askLog} />}
      {logging && logItems.length > 0 && <LogSheet items={logItems} phone={phone} onClose={() => setLogging(null)} onChanged={changed} />}
      {budgetAct && <BudgetSheet kind={budgetAct.kind} budget={budgetAct.budget} vendors={data.vendors || []} today={today} phone={phone} onClose={() => setBudgetAct(null)} onChanged={changed} />}
    </div>
  )
}
