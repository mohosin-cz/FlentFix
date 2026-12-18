import { useState, useEffect, useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useIsMobile } from '../../hooks/useIsMobile'
import { initials, avatarColor, signedDocUrls, signedDocUrl } from '../../utils/vendorHub'
import { isPdfPath, typeForPath } from '../../utils/assetFiles'
import DocViewer from '../../components/vendor/DocViewer'
import SearchField from '../../components/vendor/SearchField'
import { CATEGORY, SUB, whatOf, METHOD, M, statusOf, num, rupee, todayIST, dayLabel, whenLabel, budgetUse, budgetTone } from '../../utils/expenses'

// Vendor management → Expenses.
//
// Two jobs, in the order they are done: check the bills vendors have sent
// (To verify), then pay back the ones they paid for themselves (To pay, one
// payment per vendor). Budgets sit beside that: money a vendor is carrying,
// how much is left, and the top-up that starts the next round.
//
// Rules live in the database (vendor_expenses.sql). A budget bill is verified
// but never paid — that money moved when the budget was funded.

const F = "var(--font-nav, 'Urbanist', 'Poppins', sans-serif)"
const MONO = 'var(--font-mono, monospace)'
const C = { text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)', border: 'var(--border, #2e3040)', panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', bg: 'var(--bg, #16171f)', accent: 'var(--accent, #c8963e)' }

// ── small pieces ───────────────────────────────────────────────────────────
function Panel({ title, meta, right, children, pad = false }) {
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
function Stat({ label, value, sub, tone, onClick, on }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick}
      style={{ flex: '1 1 150px', minWidth: 0, textAlign: 'left', background: C.panel, border: `1px solid ${on ? C.accent : C.border}`, borderRadius: 12, padding: '11px 13px', cursor: onClick ? 'pointer' : 'default', fontFamily: F, color: C.text }}>
      <div style={{ fontSize: 12, color: C.muted }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.1, marginTop: 3, color: tone || C.text, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: C.dim, marginTop: 2 }}>{sub}</div>}
    </button>
  )
}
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
      <div style={{ fontSize: 26, marginBottom: 8 }}>{icon}</div>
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
              {isPdfPath(p) ? <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}><span style={{ fontSize: 26 }}>📄</span>PDF {i + 1}</span>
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
  const [f, setF] = useState({ amount: String(num(e.amount)), category: e.category, sub: e.sub || '', spent_on: e.spent_on, pid: e.pid || '', merchant: e.merchant || '', note: e.note || '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const set = (k, v) => setF(x => ({ ...x, [k]: v }))
  const prop = properties.find(p => p.pid === f.pid.trim())
  const badPid = f.pid.trim() && !prop

  async function save() {
    setBusy(true); setErr('')
    const { error } = await supabase.rpc('vendor_expense_edit', { p_id: e.id, p_amount: Number(f.amount), p_category: f.category, p_spent_on: f.spent_on, p_pid: f.pid.trim() || null, p_merchant: f.merchant.trim() || null, p_note: f.note.trim() || null, p_sub: f.category === 'materials' ? (f.sub || null) : null })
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
        <Btn tone="primary" onClick={save} disabled={busy || !(Number(f.amount) > 0) || !f.spent_on || badPid}>{busy ? 'Saving…' : 'Save corrections'}</Btn>
        <Btn onClick={onCancel} disabled={busy}>Cancel</Btn>
      </div>
      <div style={{ fontSize: 11.5, color: C.muted }}>What the vendor first sent is kept, and they see that it was corrected.</div>
    </div>
  )
}

// ── one bill, opened ───────────────────────────────────────────────────────
function BillSheet({ e, budget, properties, today, phone, onClose, onChanged, onPay, onLog }) {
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
        {row('For', `${cat.icon} ${cat.label}`)}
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

function BudgetCard({ b, bills, onAct, onOpenBill }) {
  const [open, setOpen] = useState(false)
  const tone = budgetTone(b)
  const ink = !b.active ? M.grey : tone === 'out' ? M.red : tone === 'low' ? M.amber : M.green
  const restore = Math.max(num(b.limit) - num(b.balance), 0)
  // one timeline: money in (top-ups) and money out (bills), newest first
  const history = useMemo(() => [
    ...(b.topups || []).map(t => ({ k: 't' + t.id, at: t.paid_on, kind: 'in', amount: t.amount, text: `${t.note === 'Budget opened' ? 'Budget opened' : 'Topped up'} · ${METHOD[t.method] || t.method}${t.reference ? ` · ${t.reference}` : ''}${t.by ? ` · ${t.by}` : ''}` })),
    ...bills.map(e => ({ k: 'e' + e.id, at: e.spent_on, kind: 'out', amount: e.counted, e, text: `${whatOf(e).label}${e.merchant ? ` · ${e.merchant}` : ''}` })),
  ].sort((x, y) => String(y.at).localeCompare(String(x.at))), [b.topups, bills])

  return (
    <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, opacity: b.active ? 1 : 0.7 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <Avatar name={b.name} size={34} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</div>
          <div style={{ fontSize: 12, color: C.muted }}>{b.purpose} · {b.trade} · round {b.cycle}</div>
        </div>
        {!b.active ? <Chip ink={M.grey} soft={M.greySoft}>Closed</Chip>
          : tone === 'out' ? <Chip ink={M.red} soft={M.redSoft}>Used up</Chip>
          : tone === 'low' ? <Chip ink={M.amber} soft={M.amberSoft}>Running low</Chip>
          : <Chip ink={M.green} soft={M.greenSoft}>Running</Chip>}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 7 }}>
        <span style={{ fontSize: 26, fontWeight: 700, color: ink, fontVariantNumeric: 'tabular-nums' }}>{rupee(b.balance)}</span>
        <span style={{ fontSize: 12.5, color: C.muted }}>left of {rupee(b.limit)}</span>
      </div>
      <div style={{ height: 7, borderRadius: 4, background: C.input, overflow: 'hidden' }}>
        <div style={{ width: `${(1 - budgetUse(b)) * 100}%`, height: '100%', background: ink, borderRadius: 4 }} />
      </div>
      <div style={{ display: 'flex', gap: '3px 14px', flexWrap: 'wrap', fontSize: 12, color: C.dim }}>
        <span>{rupee(b.used)} used this round</span>
        {num(b.pending) > 0 && <span style={{ color: M.amber }}>{rupee(b.pending)} to verify</span>}
        <span>{rupee(b.funded)} given in all</span>
        {b.last_topup && <span>last paid {dayLabel(b.last_topup.paid_on)}</span>}
      </div>
      {!b.active && b.close_note && <div style={{ fontSize: 12, color: C.muted }}>{b.close_note}</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {b.active && <Btn tone={tone === 'ok' ? undefined : 'primary'} small onClick={() => onAct('topup', b)} disabled={restore <= 0} title={restore <= 0 ? 'The budget is full' : ''}>Top up{restore > 0 ? ` ${rupee(restore)}` : ''}</Btn>}
        {b.active && <Btn small onClick={() => onAct('edit', b)}>Change</Btn>}
        {b.active && <Btn small onClick={() => onAct('close', b)}>Close</Btn>}
        <Btn small onClick={() => setOpen(o => !o)}>{open ? 'Hide history' : `History · ${history.length}`}</Btn>
      </div>
      {open && (
        <div style={{ border: `1px solid ${C.border}`, borderRadius: 10, overflow: 'hidden' }}>
          {history.length === 0 && <div style={{ padding: 12, fontSize: 12.5, color: C.muted }}>Nothing yet.</div>}
          {history.map((h, n) => {
            const st = h.e ? statusOf(h.e) : null
            const dead = h.e && (h.e.status === 'rejected')
            return (
              <button key={h.k} type="button" onClick={() => h.e && onOpenBill(h.e)} disabled={!h.e}
                style={{ display: 'flex', alignItems: 'center', gap: 9, width: '100%', textAlign: 'left', padding: '8px 11px', minHeight: 42, background: 'none', border: 'none', borderTop: n ? `1px solid ${C.border}` : 'none', color: C.text, cursor: h.e ? 'pointer' : 'default', fontFamily: F }}>
                <span style={{ width: 54, flexShrink: 0, fontSize: 11.5, color: C.muted }}>{dayLabel(h.at).replace(/^\w+ /, '')}</span>
                <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.text}</span>
                {st && st.key !== 'approved' && <Chip ink={st.ink} soft={st.soft}>{st.label}</Chip>}
                <span style={{ fontSize: 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: h.kind === 'in' ? M.green : C.text, textDecoration: dead ? 'line-through' : 'none' }}>{h.kind === 'in' ? '+' : '−'}{rupee(h.amount)}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ── the tab ────────────────────────────────────────────────────────────────
const QUEUES = [['verify', 'To verify'], ['pay', 'To pay'], ['unlogged', 'Not in property log'], ['done', 'Settled'], ['rejected', 'Rejected'], ['all', 'All']]
// verified spend on a property that the property's payment log does not show yet
const unlogged = (e) => !!e.pid && !e.payment && (e.status === 'approved' || e.status === 'paid')
const inQueue = (e, q) => q === 'all' ? true
  : q === 'verify' ? e.status === 'submitted'
  : q === 'pay' ? (e.status === 'approved' && e.source === 'own')
  : q === 'unlogged' ? unlogged(e)
  : q === 'done' ? (e.status === 'paid' || (e.status === 'approved' && e.source === 'budget'))
  : e.status === 'rejected'
const SORTS = [['new', 'Newest first'], ['old', 'Oldest first'], ['high', 'Amount: high to low'], ['low', 'Amount: low to high']]

export default function ExpensesTab() {
  const phone = useIsMobile(640)
  const [params, setParams] = useSearchParams()
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [vendor, setVendor] = useState('')
  const [category, setCategory] = useState('')
  const [source, setSource] = useState('')
  const [whose, setWhose] = useState('')
  const [sort, setSort] = useState('new')
  const [paying, setPaying] = useState(null)
  const [logging, setLogging] = useState(null)       // ids of claims to check against the property log
  const [budgetAct, setBudgetAct] = useState(null)   // { kind, budget }
  const [showClosed, setShowClosed] = useState(false)

  const view = params.get('view') === 'budgets' ? 'budgets' : 'bills'
  const queue = QUEUES.some(x => x[0] === params.get('q')) ? params.get('q') : 'verify'
  const openId = params.get('exp')
  const setParam = useCallback((patch) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) { if (v == null || v === '') next.delete(k); else next.set(k, v) }
    setParams(next, { replace: true })
  }, [params, setParams])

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

  const counts = useMemo(() => {
    const c = { verify: { n: 0, amt: 0, mine: 0 }, pay: { n: 0, amt: 0, vendors: new Set() }, unlogged: { n: 0 } }
    for (const e of all) {
      if (e.status === 'submitted') { c.verify.n++; c.verify.amt += num(e.amount); if (e.mine) c.verify.mine++ }
      if (unlogged(e)) c.unlogged.n++
      if (e.status === 'approved' && e.source === 'own') { c.pay.n++; c.pay.amt += num(e.counted); c.pay.vendors.add(e.vendor_id) }
    }
    return c
  }, [all])
  const running = budgets.filter(b => b.active)
  const needTop = running.filter(b => budgetTone(b) !== 'ok')

  const list = useMemo(() => {
    const term = q.trim().toLowerCase()
    const out = all.filter(e => inQueue(e, queue)
      && (!vendor || e.vendor_id === vendor)
      && (!category || e.category === category)
      && (!source || e.source === source)
      && (!whose || e.mine)
      && (!term || [e.name, e.ref, e.merchant, e.pid, e.property, e.note, e.trade, whatOf(e).label].some(x => String(x || '').toLowerCase().includes(term))))
    const by = sort === 'old' ? (a, b) => String(a.created_at).localeCompare(String(b.created_at))
      : sort === 'high' ? (a, b) => num(b.counted) - num(a.counted)
      : sort === 'low' ? (a, b) => num(a.counted) - num(b.counted)
      : (a, b) => String(b.created_at).localeCompare(String(a.created_at))
    return out.sort(by)
  }, [all, queue, q, vendor, category, source, whose, sort])
  const listTotal = list.reduce((t, e) => t + num(e.counted), 0)

  // To pay is worked one vendor at a time: one transfer covers all their claims.
  const payGroups = useMemo(() => {
    if (queue !== 'pay') return []
    const m = new Map()
    for (const e of list) { if (!m.has(e.vendor_id)) m.set(e.vendor_id, []); m.get(e.vendor_id).push(e) }
    return [...m.values()]
  }, [list, queue])

  const vendorOptions = useMemo(() => {
    const seen = new Map()
    for (const e of all) seen.set(e.vendor_id, e.name)
    return [['', 'All vendors'], ...[...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]))]
  }, [all])
  const filtered = q || vendor || category || source || whose
  const opened = openId ? all.find(e => e.id === openId) : null

  // keepOpen: a correction or a payment-log step leaves the bill on screen
  // once money has moved (or a budget bill is verified), check the property's payment log
  const askLog = (items) => {
    const ids = items.filter(i => i.pid && !i.payment).map(i => i.id)
    setPaying(null); setParam({ exp: null }); setLogging(ids.length ? ids : null); reload()
  }
  const logItems = logging ? logging.map(id => all.find(e => e.id === id)).filter(Boolean) : []
  const changed = (keepOpen) => { setPaying(null); setBudgetAct(null); if (keepOpen !== true) setParam({ exp: null }); reload() }

  if (err && !data) return <Warn>{err}</Warn>
  if (!data) return <div aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>{[76, 260].map((h, i) => <div key={i} style={{ height: h, borderRadius: 12, background: C.panel, opacity: 0.6 }} />)}</div>

  const row = (e, n, withVendor = true) => {
    const st = statusOf(e)
    const cat = whatOf(e)
    const att = attendanceRead(e)
    return (
      <button key={e.id} type="button" onClick={() => setParam({ exp: e.id })}
        style={{ display: 'flex', alignItems: 'center', gap: 11, width: '100%', textAlign: 'left', padding: '10px 14px', minHeight: 56, background: 'none', border: 'none', borderTop: n ? `1px solid ${C.border}` : 'none', color: C.text, cursor: 'pointer', fontFamily: F }}>
        {withVendor ? <Avatar name={e.name} /> : <span aria-hidden="true" style={{ width: 30, textAlign: 'center', fontSize: 17 }}>{cat.icon}</span>}
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>{withVendor ? e.name : `${cat.label}${e.merchant ? ` · ${e.merchant}` : ''}`}</span>
            {e.source === 'budget' && <Chip ink={M.blue} soft={M.blueSoft}>Budget</Chip>}
            {e.dup && e.status === 'submitted' && <Chip ink={M.amber} soft={M.amberSoft} title={`Same amount and day as ${e.dup}`}>Duplicate?</Chip>}
            {e.status === 'submitted' && e.pid && att?.short && <Chip ink={att.tone === 'ok' ? M.green : att.tone === 'warn' ? M.red : M.amber} soft={att.tone === 'ok' ? M.greenSoft : att.tone === 'warn' ? M.redSoft : M.amberSoft} title="From the vendor’s attendance that day">{att.tone === 'ok' ? '✓ ' : ''}{att.short}</Chip>}
            {unlogged(e) && queue !== 'unlogged' && <Chip ink={M.amber} soft={M.amberSoft} title="Not in the property’s payment log yet">Not in PID log</Chip>}
            {e.edited_by && <Chip ink={M.grey} soft={M.greySoft} title={`Corrected by ${e.edited_by}`}>Corrected</Chip>}
          </span>
          <span style={{ display: 'block', fontSize: 12, color: C.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {withVendor && <>{cat.icon} {cat.label}{e.merchant ? ` · ${e.merchant}` : ''} · </>}{dayLabel(e.spent_on)}{e.pid ? ` · ${e.property || 'PID ' + e.pid}` : ''} · {e.ref}
          </span>
        </span>
        <span style={{ textAlign: 'right', flexShrink: 0 }}>
          <span style={{ display: 'block', fontSize: 14.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', textDecoration: e.status === 'rejected' ? 'line-through' : 'none' }}>{rupee(e.counted)}</span>
          {queue === 'all' || queue === 'done' ? <Chip ink={st.ink} soft={st.soft}>{st.label}</Chip> : <span style={{ fontSize: 11.5, color: C.muted }}>{whenLabel(e.created_at)}</span>}
        </span>
      </button>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontFamily: F, maxWidth: 1180, margin: '0 auto' }}>
      {err && <Warn>{err}</Warn>}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Stat label="To verify" value={counts.verify.n} sub={counts.verify.n ? `${rupee(counts.verify.amt)}${counts.verify.mine ? ` · ${counts.verify.mine} for you` : ''}` : 'Nothing waiting'} tone={counts.verify.n ? M.amber : undefined}
          on={view === 'bills' && queue === 'verify'} onClick={() => setParam({ view: null, q: 'verify' })} />
        <Stat label="To pay" value={rupee(counts.pay.amt)} sub={counts.pay.n ? `${counts.pay.n} claim${counts.pay.n === 1 ? '' : 's'} · ${counts.pay.vendors.size} vendor${counts.pay.vendors.size === 1 ? '' : 's'}` : 'Nothing owed'} tone={counts.pay.n ? M.blue : undefined}
          on={view === 'bills' && queue === 'pay'} onClick={() => setParam({ view: null, q: 'pay' })} />
        <Stat label="Paid out this month" value={rupee(num(data.paid_this_month) + num(data.topups_this_month))} sub={`${rupee(data.paid_this_month)} claims · ${rupee(data.topups_this_month)} budgets`} />
        <Stat label="Budgets" value={running.length} sub={needTop.length ? `${needTop.length} need a top-up` : running.length ? 'All have money left' : 'None running'} tone={needTop.length ? M.red : undefined}
          on={view === 'budgets'} onClick={() => setParam({ view: 'budgets' })} />
      </div>

      <div role="tablist" style={{ display: 'flex', gap: 6 }}>
        {[['bills', 'Bills & claims'], ['budgets', `Budgets${running.length ? ` · ${running.length}` : ''}`]].map(([k, l]) => (
          <button key={k} role="tab" aria-selected={view === k} type="button" onClick={() => setParam({ view: k === 'budgets' ? 'budgets' : null })}
            style={{ minHeight: 38, padding: '0 14px', borderRadius: 9, border: `1px solid ${view === k ? C.accent : C.border}`, background: view === k ? 'rgba(200,150,62,0.12)' : C.panel, color: view === k ? C.accent : C.dim, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: F }}>{l}</button>
        ))}
      </div>

      {view === 'bills' && (
        <Panel title={QUEUES.find(x => x[0] === queue)[1]} meta={`${list.length} · ${rupee(listTotal)}`}>
          <div style={{ display: 'flex', gap: 6, padding: '10px 14px 0', overflowX: 'auto' }}>
            {QUEUES.map(([k, l]) => {
              const n = k === 'verify' ? counts.verify.n : k === 'pay' ? counts.pay.n : k === 'unlogged' ? counts.unlogged.n : null
              return (
                <button key={k} type="button" aria-pressed={queue === k} onClick={() => setParam({ q: k })}
                  style={{ flexShrink: 0, minHeight: 34, padding: '0 12px', borderRadius: 17, border: `1px solid ${queue === k ? C.accent : C.border}`, background: queue === k ? 'rgba(200,150,62,0.12)' : 'transparent', color: queue === k ? C.accent : C.dim, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>
                  {l}{n ? ` · ${n}` : ''}
                </button>
              )
            })}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '10px 14px' }}>
            <SearchField value={q} onChange={setQ} placeholder="Vendor, bill no., shop, property…" ariaLabel="Search bills" count={list.length} total={all.filter(e => inQueue(e, queue)).length} />
            <Select label="Vendor" value={vendor} onChange={setVendor} options={vendorOptions} />
            <Select label="Category" value={category} onChange={setCategory} options={[['', 'All kinds'], ...Object.entries(CATEGORY).map(([k, v]) => [k, v.label])]} />
            <Select label="Paid from" value={source} onChange={setSource} options={[['', 'Own money + budget'], ['own', 'Own money'], ['budget', 'Budget']]} />
            <Select label="Whose" value={whose} onChange={setWhose} options={[['', 'Everyone’s'], ['mine', 'For me to check']]} />
            <Select label="Sort" value={sort} onChange={setSort} options={SORTS} />
            {filtered && <Btn small onClick={() => { setQ(''); setVendor(''); setCategory(''); setSource(''); setWhose('') }}>Clear</Btn>}
          </div>

          {list.length === 0 && (filtered
            ? <Empty icon="🔎" title="Nothing matches">Try a different search, or clear the filters.</Empty>
            : queue === 'verify' ? <Empty icon="✓" title="Nothing to verify">When a vendor sends a bill from the Claims tab in their app, it lands here to be checked.</Empty>
            : queue === 'unlogged' ? <Empty icon="✓" title="Every verified claim is in its property’s log">A verified claim against a property that is missing from that property’s payment log shows here, to be added in one step.</Empty>
            : queue === 'pay' ? <Empty icon="₹" title="Nothing to pay">Approved claims that vendors paid for themselves wait here until you record the payment.</Empty>
            : all.length === 0 ? <Empty icon="🧾" title="No bills yet">Vendors raise expenses from the Claims tab in their Attend app. Give a vendor a budget from the Budgets view to get them started.</Empty>
            : <Empty icon="·" title="Nothing here">No bills in this list.</Empty>)}

          {queue === 'pay' ? payGroups.map((g, gi) => {
            const total = g.reduce((t, e) => t + num(e.counted), 0)
            return (
              <div key={g[0].vendor_id} style={{ borderTop: `1px solid ${C.border}`, marginTop: gi ? 0 : 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'rgba(127,147,184,0.06)', flexWrap: 'wrap' }}>
                  <Avatar name={g[0].name} />
                  <span style={{ flex: 1, minWidth: 120 }}>
                    <span style={{ display: 'block', fontSize: 13.5, fontWeight: 600 }}>{g[0].name}</span>
                    <span style={{ fontSize: 12, color: C.muted }}>{g.length} claim{g.length === 1 ? '' : 's'}{g[0].upi ? ` · ${g[0].upi}` : ''}</span>
                  </span>
                  <Btn tone="primary" onClick={() => setPaying(g)}>Pay {rupee(total)}</Btn>
                </div>
                {g.map((e, n) => row(e, n + 1, false))}
              </div>
            )
          }) : list.map((e, n) => row(e, n))}
        </Panel>
      )}

      {view === 'budgets' && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 200, fontSize: 12.5, color: C.muted, lineHeight: 1.5 }}>
              Money a vendor carries for a purpose. Each bill they file comes off it; a top-up restores it and starts the next round.
            </div>
            <Btn tone="primary" onClick={() => setBudgetAct({ kind: 'open' })}>+ Give a budget</Btn>
          </div>
          {running.length === 0 && (
            <Panel title="Running budgets">
              <Empty icon="👛" title="No budgets running">Give a vendor a budget — say ₹5,000 for travel. They file each cab or fuel bill against it from their app, and you top it up when it runs out.</Empty>
            </Panel>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: phone ? '1fr' : 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12 }}>
            {[...running].sort((a, b) => num(a.balance) / num(a.limit) - num(b.balance) / num(b.limit)).map(b => (
              <BudgetCard key={b.id} b={b} bills={all.filter(e => e.budget_id === b.id && e.source === 'budget')}
                onAct={(kind, budget) => setBudgetAct({ kind, budget })} onOpenBill={e => setParam({ exp: e.id })} />
            ))}
          </div>
          {budgets.some(b => !b.active) && (
            <div>
              <Btn small onClick={() => setShowClosed(s => !s)}>{showClosed ? 'Hide closed budgets' : `Closed budgets · ${budgets.filter(b => !b.active).length}`}</Btn>
              {showClosed && (
                <div style={{ display: 'grid', gridTemplateColumns: phone ? '1fr' : 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12, marginTop: 10 }}>
                  {budgets.filter(b => !b.active).map(b => (
                    <BudgetCard key={b.id} b={b} bills={all.filter(e => e.budget_id === b.id && e.source === 'budget')} onAct={() => {}} onOpenBill={e => setParam({ exp: e.id })} />
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {opened && !paying && !logging && (
        <BillSheet key={opened.id + opened.status + (opened.edited_at || '')} e={opened} budget={budgetById[opened.budget_id]} properties={data.properties || []} today={today} phone={phone}
          onClose={() => setParam({ exp: null })} onChanged={changed} onPay={setPaying} onLog={askLog} />
      )}
      {paying && <PaySheet items={paying} today={today} phone={phone} onClose={() => setPaying(null)} onPaid={askLog} />}
      {logging && logItems.length > 0 && <LogSheet items={logItems} phone={phone} onClose={() => setLogging(null)} onChanged={changed} />}
      {budgetAct && <BudgetSheet kind={budgetAct.kind} budget={budgetAct.budget} vendors={data.vendors || []} today={today} phone={phone} onClose={() => setBudgetAct(null)} onChanged={changed} />}
    </div>
  )
}
