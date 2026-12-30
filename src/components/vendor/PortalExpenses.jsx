import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../../lib/supabase'
import CaptureUpload from './CaptureUpload'
import SitePicker from '../attend/SitePicker'
import { newSubmissionId } from '../../utils/vendorOnboard'
import { CATEGORY, SUB, orderedSubs, whatOf, METHOD, M, statusOf, num, rupee, todayIST, addDays, dayLabel, budgetUse, budgetTone, expenseFolder, VEHICLE, travelOf, rpcWithTravel } from '../../utils/expenses'

// The vendor's money, in the portal: the budget they are carrying, and what
// they are owed for things they paid for themselves.
//
// The budget comes first because it is the number that changes every day —
// how much of the ₹5,000 is left. Filing a bill is one button under it. A
// bill is the photo first, then the amount, because the photo is the part
// that cannot be done later from memory.

const MONO = 'var(--font-mono, monospace)'
const C = { text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)', border: 'var(--border, #2e3040)', panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', bg: 'var(--bg, #16171f)', accent: 'var(--accent, #c8963e)' }
const MAX_FILES = 4

function Card({ title, right, children, pad = true }) {
  return (
    <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 14, overflow: 'hidden' }}>
      {title && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '12px 14px 0' }}>
          <span style={{ flex: 1, fontSize: 13, fontWeight: 700, color: C.text }}>{title}</span>
          {right}
        </div>
      )}
      <div style={{ padding: pad ? '10px 14px 14px' : 0 }}>{children}</div>
    </div>
  )
}
function Chip({ ink, soft, children }) {
  return <span style={{ fontSize: 11, fontWeight: 700, color: ink, background: soft, borderRadius: 6, padding: '3px 8px', whiteSpace: 'nowrap', fontFamily: MONO }}>{children}</span>
}
function Note({ tone = 'info', children }) {
  const ink = tone === 'warn' ? M.red : tone === 'ok' ? M.green : tone === 'amber' ? M.amber : M.blue
  const soft = tone === 'warn' ? M.redSoft : tone === 'ok' ? M.greenSoft : tone === 'amber' ? M.amberSoft : M.blueSoft
  return <div style={{ borderLeft: `3px solid ${ink}`, background: soft, borderRadius: '0 8px 8px 0', padding: '8px 11px', fontSize: 12.5, color: C.text, lineHeight: 1.45 }}>{children}</div>
}
function Label({ children }) { return <div style={{ fontSize: 12, color: C.muted, marginBottom: 7 }}>{children}</div> }
const field = { width: '100%', boxSizing: 'border-box', minHeight: 48, padding: '0 12px', fontSize: 16, color: C.text, background: C.input, border: `1px solid ${C.border}`, borderRadius: 10, outline: 'none', fontFamily: 'inherit' }
const pill = (on, ink = C.accent) => ({ minHeight: 44, padding: '0 10px', borderRadius: 10, border: `1px solid ${on ? ink : C.border}`, background: on ? 'rgba(200,150,62,0.12)' : C.input, color: on ? ink : C.dim, fontWeight: on ? 700 : 500, fontSize: 13, cursor: 'pointer', fontFamily: MONO, WebkitTapHighlightColor: 'transparent' })

// ── the budget ─────────────────────────────────────────────────────────────
function BudgetCard({ b, topups, onFile }) {
  const tone = budgetTone(b)
  const ink = tone === 'out' ? M.red : tone === 'low' ? M.amber : M.green
  const bal = num(b.balance)
  const last = topups[0]
  return (
    <Card>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span style={{ flex: 1, fontSize: 12.5, color: C.muted }}>{b.purpose} budget</span>
          <span style={{ fontSize: 11.5, color: C.muted, fontFamily: MONO }}>of {rupee(b.limit)}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span style={{ fontSize: 34, fontWeight: 800, color: ink, fontFamily: MONO, fontVariantNumeric: 'tabular-nums', lineHeight: 1 }}>{rupee(Math.max(bal, 0))}</span>
          <span style={{ fontSize: 13, color: C.dim }}>left</span>
        </div>
        <div style={{ height: 8, borderRadius: 4, background: C.input, overflow: 'hidden' }}>
          <div style={{ width: `${(1 - budgetUse(b)) * 100}%`, height: '100%', background: ink, borderRadius: 4, transition: 'width .3s' }} />
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12, color: C.muted, fontFamily: MONO }}>
          <span>{rupee(b.used)} used</span>
          {num(b.pending) > 0 && <span>{rupee(b.pending)} being checked</span>}
          {last && <span>last topped up {dayLabel(last.paid_on)}</span>}
        </div>
        {tone === 'out' && (
          <Note tone="warn">
            {bal < 0
              ? <>You have spent <b>{rupee(-bal)}</b> more than the budget. Keep filing your bills — the office adds it to the next top-up.</>
              : <>The budget is used up. The office has been told and will top it up.</>}
          </Note>
        )}
        {tone === 'low' && <Note tone="amber">Running low. The office has been told.</Note>}
        <button type="button" onClick={onFile}
          style={{ width: '100%', minHeight: 52, borderRadius: 12, border: 'none', background: C.accent, color: '#16171f', fontSize: 15.5, fontWeight: 700, cursor: 'pointer', fontFamily: MONO }}>
          + Add a bill
        </button>
      </div>
    </Card>
  )
}

// ── file a bill ────────────────────────────────────────────────────────────
function BillForm({ token, data, startSource, onDone, onClose }) {
  const today = data.today || todayIST()
  const budget = data.budget
  const [source, setSource] = useState(budget ? startSource : 'own')
  const [category, setCategory] = useState(budget && startSource === 'budget' ? 'travel' : 'materials')
  const [sub, setSub] = useState('')
  const [vehicle, setVehicle] = useState('')          // travel only: bike · auto · cab
  const [people, setPeople] = useState(1)             // travel only: how many went on this fare
  const [amount, setAmount] = useState('')
  const [spentOn, setSpentOn] = useState(today)
  const [pid, setPid] = useState('')
  const [noPid, setNoPid] = useState(false)
  const [merchant, setMerchant] = useState('')
  const [note, setNote] = useState('')
  const [docs, setDocs] = useState([])
  const [folder] = useState(() => expenseFolder(newSubmissionId()))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const amt = Number(amount)
  const after = budget && source === 'budget' && amt > 0 ? num(budget.balance) - amt : null
  const isJob = category === 'materials'
  const subs = orderedSubs(data.trade, data.usual)
  const needsSub = isJob && !sub
  const isTravel = category === 'travel'
  const needsVehicle = isTravel && !vehicle
  const needsNote = (category === 'other' || (isJob && sub === 'other')) && !note.trim()
  const blocked = !(amt > 0) || docs.length === 0 || needsSub || needsVehicle || needsNote || (!pid && !noPid)
  const why = docs.length === 0 ? 'Add a photo of the bill.' : !(amt > 0) ? 'Enter the amount on the bill.' : needsSub ? 'Choose what you bought or paid for.' : needsVehicle ? 'Choose bike, auto or cab.' : (!pid && !noPid) ? 'Choose the property, or say it was not for one.' : needsNote ? 'Say what it was for.' : ''

  const setDoc = (i, path) => setDocs(d => {
    const next = [...d]
    if (path) next[i] = path; else next.splice(i, 1)
    return next
  })

  async function send() {
    setBusy(true); setErr('')
    const { data: out, error } = await rpcWithTravel(supabase, 'attend_expense_submit', {
      p_token: token, p_source: source, p_category: category, p_amount: amt, p_spent_on: spentOn,
      p_pid: noPid ? null : pid, p_merchant: merchant.trim() || null, p_note: note.trim() || null, p_docs: docs,
      p_sub: isJob ? sub : null,
      p_vehicle: isTravel ? vehicle : null, p_people: isTravel ? people : null,
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    onDone(out)
  }

  const slots = docs.length < MAX_FILES ? [...docs, null] : docs

  return (
    <Card title={source === 'budget' ? 'Add a bill' : 'Claim an expense'} right={<button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: C.muted, fontSize: 12.5, cursor: 'pointer', fontFamily: MONO, minHeight: 32 }}>Close</button>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
        {budget && (
          <div>
            <Label>How was it paid?</Label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <button type="button" aria-pressed={source === 'budget'} onClick={() => setSource('budget')} style={pill(source === 'budget')}>From my budget</button>
              <button type="button" aria-pressed={source === 'own'} onClick={() => setSource('own')} style={pill(source === 'own')}>My own money</button>
            </div>
            <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>
              {source === 'budget' ? `It comes off your ${budget.purpose.toLowerCase()} budget.` : 'The office checks it and pays you back.'}
            </div>
          </div>
        )}

        <div>
          <Label>Photo of the bill or receipt</Label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {slots.map((p, i) => (
              <CaptureUpload key={p || `new-${docs.length}`} supabase={supabase} folder={folder} name={`bill-${i + 1}`} value={p}
                onChange={path => setDoc(i, path)}
                hint={i === 0 ? 'A clear photo, a screenshot, or a PDF' : 'Another page, or the payment screenshot'}
                camTitle="Photo of the bill" doneLabel={i === 0 ? 'Bill attached' : `File ${i + 1} attached`} icon="🧾" />
            ))}
          </div>
        </div>

        <div>
          <Label>Amount on the bill</Label>
          <div style={{ display: 'flex', alignItems: 'center', background: C.input, border: `1px solid ${C.border}`, borderRadius: 10, overflow: 'hidden' }}>
            <span style={{ padding: '0 4px 0 14px', fontSize: 20, color: C.dim, fontFamily: MONO }}>₹</span>
            <input value={amount} onChange={e => setAmount(e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1'))} inputMode="decimal" placeholder="0"
              style={{ ...field, border: 'none', background: 'none', fontSize: 22, fontWeight: 700, fontFamily: MONO, minHeight: 54, paddingLeft: 4 }} />
          </div>
          {after != null && (
            <div style={{ fontSize: 12, color: after < 0 ? M.red : C.muted, marginTop: 6, fontFamily: MONO }}>
              {after < 0 ? `${rupee(-after)} more than what is left — that is fine, file it anyway` : `${rupee(after)} will be left in your budget`}
            </div>
          )}
        </div>

        <div>
          <Label>What was it for?</Label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
            {Object.entries(CATEGORY).map(([k, v]) => (
              <button key={k} type="button" aria-pressed={category === k} onClick={() => setCategory(k)} style={{ ...pill(category === k), fontFamily: 'inherit', fontSize: 12.5 }}>
                <span aria-hidden="true" style={{ marginRight: 5 }}>{v.icon}</span>{v.label}
              </button>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>{CATEGORY[category].hint}</div>
        </div>

        {isTravel && (
          <div>
            <Label>How did you travel?</Label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
              {Object.entries(VEHICLE).map(([k, l]) => (
                <button key={k} type="button" aria-pressed={vehicle === k} onClick={() => setVehicle(k)}
                  style={{ ...pill(vehicle === k), fontFamily: 'inherit', fontSize: 13.5, minHeight: 48 }}>{l}</button>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12 }}>
              <span style={{ flex: 1, fontSize: 13, color: C.dim }}>How many people travelled?<span style={{ display: 'block', fontSize: 11.5, color: C.muted }}>Count yourself too.</span></span>
              <button type="button" aria-label="One person fewer" onClick={() => setPeople(n => Math.max(1, n - 1))} disabled={people <= 1}
                style={{ ...pill(false), fontFamily: 'inherit', width: 48, minHeight: 48, fontSize: 20, opacity: people <= 1 ? 0.4 : 1 }}>−</button>
              <span aria-live="polite" style={{ minWidth: 28, textAlign: 'center', fontSize: 18, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{people}</span>
              <button type="button" aria-label="One person more" onClick={() => setPeople(n => Math.min(20, n + 1))} disabled={people >= 20}
                style={{ ...pill(false), fontFamily: 'inherit', width: 48, minHeight: 48, fontSize: 20, opacity: people >= 20 ? 0.4 : 1 }}>+</button>
            </div>
          </div>
        )}

        {isJob && (
          <div>
            <Label>What did you buy or pay for?</Label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {subs.map(k => (
                <button key={k} type="button" aria-pressed={sub === k} onClick={() => setSub(k)}
                  style={{ ...pill(sub === k), fontFamily: 'inherit', fontSize: 13, minHeight: 48, textAlign: 'left', padding: '0 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span aria-hidden="true">{SUB[k].icon}</span><span>{SUB[k].label}</span>
                </button>
              ))}
            </div>
            <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>{sub ? SUB[sub].hint : 'The ones you use most are listed first.'}</div>
          </div>
        )}

        <div>
          <Label>When did you pay?</Label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.3fr', gap: 6 }}>
            <button type="button" aria-pressed={spentOn === today} onClick={() => setSpentOn(today)} style={pill(spentOn === today)}>Today</button>
            <button type="button" aria-pressed={spentOn === addDays(today, -1)} onClick={() => setSpentOn(addDays(today, -1))} style={pill(spentOn === addDays(today, -1))}>Yesterday</button>
            <input type="date" value={spentOn} min={addDays(today, -90)} max={today} onChange={e => e.target.value && setSpentOn(e.target.value)}
              style={{ ...field, minHeight: 44, fontSize: 14, fontFamily: MONO, padding: '0 8px' }} />
          </div>
        </div>

        <div>
          {noPid ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', background: C.input, border: `1px solid ${C.border}`, borderRadius: 10 }}>
              <span style={{ flex: 1, fontSize: 13.5 }}>Not for one property</span>
              <button type="button" onClick={() => setNoPid(false)} style={{ background: 'none', border: 'none', color: C.accent, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', minHeight: 36 }}>Choose a property</button>
            </div>
          ) : (
            <>
              <SitePicker token={token} value={pid} onChange={setPid} title="Which property was it for?" />
              {!pid && <button type="button" onClick={() => { setNoPid(true); setPid('') }} style={{ background: 'none', border: 'none', padding: '8px 2px 0', color: C.dim, fontSize: 12.5, cursor: 'pointer', textAlign: 'left', minHeight: 36 }}>It was not for one property</button>}
            </>
          )}
        </div>

        <div>
          <Label>Paid to (optional)</Label>
          <input value={merchant} onChange={e => setMerchant(e.target.value)} maxLength={80} placeholder={category === 'travel' ? 'e.g. Uber, Rapido, petrol pump' : 'e.g. the shop’s name'} style={field} />
        </div>

        <div>
          <Label>{category === 'other' || (isJob && sub === 'other') ? 'What was it?' : 'Anything the office should know (optional)'}</Label>
          <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={400}
            placeholder={category === 'travel' ? 'e.g. office to PID 247 and back' : 'e.g. what you bought and why'}
            style={{ ...field, minHeight: 0, padding: '10px 12px', fontSize: 14, resize: 'none' }} />
        </div>

        {err && <Note tone="warn">{err}</Note>}
        {blocked && why && <div style={{ fontSize: 12, color: C.muted, textAlign: 'center' }}>{why}</div>}
        <button type="button" onClick={send} disabled={busy || blocked}
          style={{ width: '100%', minHeight: 52, borderRadius: 12, border: 'none', background: busy || blocked ? C.input : C.accent, color: busy || blocked ? C.muted : '#16171f', fontSize: 15.5, fontWeight: 700, cursor: busy || blocked ? 'not-allowed' : 'pointer', fontFamily: MONO }}>
          {busy ? 'Sending…' : amt > 0 ? `Send ${rupee(amt)} to the office` : 'Send to the office'}
        </button>
      </div>
    </Card>
  )
}

// ── one bill in the list ───────────────────────────────────────────────────
function BillRow({ e, token, onChanged }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const st = statusOf(e)
  const cat = whatOf(e)
  const changed = e.approved_amount != null && num(e.approved_amount) !== num(e.amount)

  async function cancel() {
    setBusy(true); setErr('')
    const { data, error } = await supabase.rpc('attend_expense_cancel', { p_token: token, p_id: e.id })
    setBusy(false)
    if (error) { setErr(error.message); return }
    onChanged(data)
  }

  return (
    <div style={{ padding: '11px 14px', borderTop: `1px solid ${C.border}`, display: 'flex', flexDirection: 'column', gap: 6, opacity: e.status === 'cancelled' ? 0.6 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span aria-hidden="true" style={{ fontSize: 16 }}>{cat.icon}</span>
        <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.merchant || cat.label}</span>
        <span style={{ fontSize: 14.5, fontWeight: 800, fontFamily: MONO, fontVariantNumeric: 'tabular-nums', textDecoration: e.status === 'rejected' || e.status === 'cancelled' ? 'line-through' : 'none' }}>{rupee(e.counted)}</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Chip ink={st.ink} soft={st.soft}>{st.vendor}</Chip>
        <span style={{ fontSize: 12, color: C.muted, fontFamily: MONO }}>
          {dayLabel(e.spent_on)} · {e.source === 'budget' ? 'from budget' : 'own money'}{travelOf(e) ? ` · ${travelOf(e)}` : ''}{e.pid ? ` · ${e.property || 'PID ' + e.pid}` : ''}
        </span>
      </div>
      {changed && <div style={{ fontSize: 12, color: C.dim }}>You claimed {rupee(e.amount)}; the office accepted {rupee(e.approved_amount)}.</div>}
      {e.edited_by && <div style={{ fontSize: 12, color: C.dim }}>The office corrected the details on this bill{e.original && num(e.original.amount) !== num(e.amount) ? ` (you entered ${rupee(e.original.amount)})` : ''}.</div>}
      {e.review_note && <Note tone={e.status === 'rejected' ? 'warn' : 'info'}>{e.reviewed_by ? `${e.reviewed_by}: ` : ''}{e.review_note}</Note>}
      {e.status === 'paid' && (
        <div style={{ fontSize: 12, color: M.green, fontFamily: MONO }}>
          Paid {dayLabel(e.paid_on)} · {METHOD[e.paid_method] || e.paid_method}{e.paid_reference ? ` · ${e.paid_reference}` : ''}
        </div>
      )}
      {err && <Note tone="warn">{err}</Note>}
      {e.status === 'submitted' && (confirm ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, fontSize: 12.5, color: C.dim }}>Take this one back?</span>
          <button type="button" onClick={() => setConfirm(false)} style={{ minHeight: 38, padding: '0 12px', borderRadius: 9, border: `1px solid ${C.border}`, background: C.input, color: C.text, fontSize: 12.5, cursor: 'pointer' }}>Keep it</button>
          <button type="button" onClick={cancel} disabled={busy} style={{ minHeight: 38, padding: '0 12px', borderRadius: 9, border: 'none', background: M.red, color: '#fff', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>{busy ? '…' : 'Take it back'}</button>
        </div>
      ) : (
        <button type="button" onClick={() => setConfirm(true)} style={{ alignSelf: 'flex-start', background: 'none', border: 'none', padding: '4px 0', color: C.muted, fontSize: 12, cursor: 'pointer', minHeight: 32, fontFamily: MONO }}>Sent by mistake? Take it back</button>
      ))}
      <div style={{ fontSize: 10.5, color: C.muted, fontFamily: MONO }}>{e.ref} · {e.doc_count} file{e.doc_count === 1 ? '' : 's'}</div>
    </div>
  )
}

// ── the tab ────────────────────────────────────────────────────────────────
const FILTERS = [['all', 'All'], ['open', 'Open'], ['paid', 'Paid'], ['rejected', 'Not accepted']]

export default function PortalExpenses({ token }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [form, setForm] = useState(null)       // null · 'budget' · 'own'
  const [sent, setSent] = useState(null)
  const [filter, setFilter] = useState('all')
  const [more, setMore] = useState(false)

  const load = useCallback(() => supabase.rpc('attend_expenses', { p_token: token }), [token])
  useEffect(() => {
    let alive = true
    load().then(({ data: d, error }) => { if (!alive) return; if (error) setErr(error.message); else { setErr(''); setData(d) } })
    return () => { alive = false }
  }, [load])

  if (err && !data) return <Note tone="warn">{err}</Note>
  if (!data) return <div aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>{[120, 70, 70].map((h, i) => <div key={i} style={{ height: h, borderRadius: 14, background: C.panel, opacity: 0.6 }} />)}</div>

  const b = data.budget
  const all = data.expenses || []
  const list = all.filter(e => filter === 'all' ? true : filter === 'open' ? (e.status === 'submitted' || (e.status === 'approved' && e.source === 'own')) : filter === 'paid' ? (e.status === 'paid' || (e.status === 'approved' && e.source === 'budget')) : e.status === 'rejected')
  const shown = more ? list : list.slice(0, 12)
  const owed = num(data.to_verify) + num(data.to_be_paid)

  function done(out) {
    const before = new Set(all.map(e => e.id))
    const fresh = (out.expenses || []).find(e => !before.has(e.id))
    setData(out); setForm(null); setSent(fresh || null); setFilter('all')
  }

  if (form) return <BillForm token={token} data={data} startSource={form} onDone={done} onClose={() => setForm(null)} />

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {sent && (
        <Note tone="ok">
          <b>Sent.</b> {sent.ref} · {rupee(sent.amount)} is with the office.
          {sent.source === 'budget' && b ? <> {rupee(Math.max(num(b.balance), 0))} left in your budget.</> : ' You will be told when it is approved and paid.'}
        </Note>
      )}

      {b && <BudgetCard b={b} topups={data.topups || []} onFile={() => { setSent(null); setForm('budget') }} />}

      <Card title={b ? 'Paid with your own money' : 'Expenses'}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            {[['Being checked', data.to_verify, M.amber], ['To be paid', data.to_be_paid, M.blue], ['Paid back', data.paid_total, M.green]].map(([l, v, ink]) => (
              <div key={l} style={{ background: C.input, borderRadius: 10, padding: '9px 10px', minWidth: 0 }}>
                <div style={{ fontSize: 11, color: C.muted }}>{l}</div>
                <div style={{ fontSize: 16, fontWeight: 800, fontFamily: MONO, fontVariantNumeric: 'tabular-nums', color: num(v) > 0 ? ink : C.dim }}>{rupee(v)}</div>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 12.5, color: C.dim, lineHeight: 1.45 }}>
            {owed > 0
              ? <>The office owes you <b style={{ color: C.text }}>{rupee(owed)}</b>{num(data.to_verify) > 0 ? ' once the bills are checked' : ''}.</>
              : 'Paid for something for work yourself? Send the bill and the office pays you back.'}
          </div>
          <button type="button" onClick={() => { setSent(null); setForm('own') }}
            style={{ width: '100%', minHeight: 50, borderRadius: 12, border: b ? `1px solid ${C.accent}` : 'none', background: b ? 'rgba(200,150,62,0.10)' : C.accent, color: b ? C.accent : '#16171f', fontSize: 15, fontWeight: 700, cursor: 'pointer', fontFamily: MONO }}>
            + Claim an expense
          </button>
        </div>
      </Card>

      <Card title="Your bills" pad={false} right={<span style={{ fontSize: 11.5, color: C.muted, fontFamily: MONO }}>{all.length}</span>}>
        {all.length > 0 && (
          <div style={{ display: 'flex', gap: 6, padding: '10px 14px', overflowX: 'auto' }}>
            {FILTERS.map(([k, l]) => (
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => { setFilter(k); setMore(false) }}
                style={{ ...pill(filter === k), minHeight: 36, fontSize: 12, flexShrink: 0 }}>{l}</button>
            ))}
          </div>
        )}
        {all.length === 0 && <div style={{ padding: '18px 14px 20px', fontSize: 13, color: C.muted, lineHeight: 1.5 }}>Nothing filed yet. Every bill you send shows here, with what the office decided.</div>}
        {all.length > 0 && list.length === 0 && <div style={{ padding: '4px 14px 18px', fontSize: 13, color: C.muted }}>Nothing here.</div>}
        {shown.map(e => <BillRow key={e.id} e={e} token={token} onChanged={setData} />)}
        {list.length > shown.length && (
          <button type="button" onClick={() => setMore(true)} style={{ width: '100%', minHeight: 46, background: 'none', border: 'none', borderTop: `1px solid ${C.border}`, color: C.accent, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
            Show {list.length - shown.length} more
          </button>
        )}
      </Card>
    </div>
  )
}
