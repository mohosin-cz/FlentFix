import { useState, useEffect, useRef, Fragment } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { HashScroll } from '../hooks/useHashScroll'
import { advanceStage } from '../utils/propertyJourney'
import { belongsInEstimate } from '../utils/generateEstimate'
import { useIsMobile } from '../hooks/useIsMobile'
import { COMPANY } from '../utils/company'
import FlentWordmark from '../components/FlentWordmark'

// The property's landlord name, synced from the Holy Grail sheet. '' when the
// property has none yet, or the column does not exist yet.
async function propertyLandlord(pid) {
  if (!pid) return ''
  const { data, error } = await supabase.from('properties').select('landlord_name').eq('pid', pid).maybeSingle()
  return error ? '' : (data?.landlord_name || '')
}

// ─── Column sanitizers ────────────────────────────────────────────────────────
const INVOICE_COLUMNS = [
  'invoice_number', 'pid', 'inspection_id', 'status',
  'issue_date', 'due_date', 'landlord_name', 'landlord_email',
  'landlord_phone', 'property_address', 'subtotal',
  'tax_rate', 'tax_amount', 'total', 'notes', 'terms',
]
const sanitizeInvoice = (data) => Object.fromEntries(
  Object.entries(data).filter(([k]) => INVOICE_COLUMNS.includes(k))
)

const LINE_ITEM_COLUMNS = ['invoice_id', 'sl_no', 'description', 'category', 'qty', 'unit', 'unit_price', 'wo_item_id', 'estimate_item_id']
const sanitizeLineItem = (data) => Object.fromEntries(
  Object.entries(data).filter(([k]) => LINE_ITEM_COLUMNS.includes(k))
)

// ─── Verified work → invoice lines ────────────────────────────────────────────
// A landlord is billed for work a vendor did and staff signed off, so this
// reads work_order_items at status 'verified' and nothing else. Pending,
// vendor-closed and disputed items are work in progress; putting them on an
// invoice bills for something that may still come back.
//
// Designer-raised lines are left out. They are scope — what the property could
// become — and they carry no inspection row to price them, so they would arrive
// at ₹0 and read as free work on a document that goes to a landlord.
//
// The price has to be fetched separately because a work order item deliberately
// has no cost on it: WorkOrdersSection snapshots an inspection into the
// vendor's copy without ever copying a price, so a vendor never sees what the
// landlord pays. material_cost + labour_cost on the inspection row is the total
// for that line rather than a rate, so it is divided back out by quantity —
// that is what keeps qty × unit_price equal to the figure the estimate used.
// ─── Where a line can come from ──────────────────────────────────────────────
// Two sources, and they answer different questions. A work order says a vendor
// did the job and staff signed it off. An estimate says the landlord approved
// the job and agreed a price. Most invoices want one or the other; some want
// both, and then the same job must not be billed twice — so both sources are
// keyed back to the inspection row they came from and deduped on it.
//
// Neither carries a line the inspection only observed. "Functional" and "Not
// available" at zero cost are findings, not work: they belong on the work order
// so a vendor can see the whole room, and nowhere near an invoice. That rule is
// belongsInEstimate, imported rather than rewritten — its own comment says the
// estimate and the work order must not drift apart, and an invoice makes three.
const SOURCES = {
  wo:       { label: 'Work orders', note: 'verified work' },
  estimate: { label: 'Estimate',    note: 'approved items — priced, and on actuals at their assumed cost' },
  both:     { label: 'Both',        note: 'verified work and approved items, deduped' },
}

async function fetchWorkOrderLines(pid, skipWoItemIds = new Set()) {
  const { data: wos, error: woErr } = await supabase
    .from('work_orders')
    .select('id, trade, work_order_items(id, area, description, quantity, status, source, inspection_line_item_id, sort_order)')
    .eq('pid', pid)
    .order('created_at', { ascending: true })
  if (woErr) throw woErr

  const verified = (wos || []).flatMap(w =>
    (w.work_order_items || [])
      .filter(i => i.status === 'verified' && i.source !== 'designer')
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
      .map(i => ({ ...i, trade: w.trade }))
  )

  const fresh = verified.filter(i => !skipWoItemIds.has(i.id))
  if (fresh.length === 0) return { lines: [], available: verified.length, observations: 0 }

  const inspIds = [...new Set(fresh.map(i => i.inspection_line_item_id).filter(Boolean))]
  let rows = new Map()
  if (inspIds.length) {
    const { data: got, error: cErr } = await supabase
      .from('inspection_line_items')
      .select('id, area, item_name, trade, issue_description, qty, material_cost, labour_cost, excluded_from_estimate')
      .in('id', inspIds)
    if (cErr) throw cErr
    rows = new Map((got || []).map(r => [r.id, r]))
  }

  // An item with no inspection row behind it cannot be judged, so it stays.
  const billable = fresh.filter(it => {
    const src = rows.get(it.inspection_line_item_id)
    return src ? belongsInEstimate(src) : true
  })

  const lines = billable.map(it => {
    const src   = rows.get(it.inspection_line_item_id)
    const total = (Number(src?.material_cost) || 0) + (Number(src?.labour_cost) || 0)
    const qty   = Number(it.quantity) > 0 ? Number(it.quantity) : 1
    // The vendor's copy of the description is the one that was worked to, so it
    // wins over the inspector's original wording.
    const raw = (it.description || '').trim() || (src?.issue_description || '').trim() || (src?.item_name || '').trim()
    return {
      description: raw,
      // Kept so the rewrite that arrives a moment later can tell a line nobody
      // has touched from one somebody has already corrected by hand.
      _raw: raw,
      category:    it.trade || src?.trade || '',
      qty,
      unit:        'job',
      unit_price:  total ? +(total / qty).toFixed(2) : 0,
      wo_item_id:  it.id,
      _insp_id:    it.inspection_line_item_id || null,
    }
  })

  return { lines, available: verified.length, observations: fresh.length - billable.length }
}

// The estimate the landlord actually saw — the most recent one for the
// property. Approved lines only, priced and on actuals. An actuals line comes
// in at its assumed figure, marked _actuals so the final cost gets checked
// before the invoice goes out.
async function fetchEstimateLines(pid, skipEstimateItemIds = new Set()) {
  const { data: est, error: eErr } = await supabase
    .from('estimates')
    .select('id')
    .eq('pid', pid)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (eErr) throw eErr
  if (!est) return { lines: [], available: 0, observations: 0 }

  const { data: items, error: iErr } = await supabase
    .from('estimate_items')
    .select('id, line_item_id, area, item_name, trade, issue_description, action, material_description, qty, material_cost, labour_cost, cost_type, sort_order')
    .eq('estimate_id', est.id)
    .eq('status', 'approved')
    .in('cost_type', ['priced', 'actuals', 'as_actuals'])
    .order('sort_order')
  if (iErr) throw iErr

  const fresh = (items || []).filter(i => !skipEstimateItemIds.has(i.id))
  const lines = fresh.map(it => {
    const total = (Number(it.material_cost) || 0) + (Number(it.labour_cost) || 0)
    const qty   = Number(it.qty) > 0 ? Number(it.qty) : 1
    const raw   = (it.issue_description || '').trim() || (it.item_name || '').trim()
    const actuals = it.cost_type === 'actuals' || it.cost_type === 'as_actuals'
    return {
      description: raw,
      _raw: raw,
      category: it.trade || '',
      qty,
      unit: 'job',
      unit_price: total ? +(total / qty).toFixed(2) : 0,
      estimate_item_id: it.id,
      _insp_id: it.line_item_id || null,
      ...(actuals ? { _actuals: true } : {}),
    }
  })

  return { lines, available: (items || []).length, observations: 0 }
}

// Both sources, with the work order winning any tie. It records what was
// actually done; the estimate records what was agreed beforehand, and where the
// two describe the same inspection row the first is the truer line to bill.
async function fetchPullLines(pid, source, { woIds = new Set(), estimateIds = new Set() } = {}) {
  const wantWo  = source === 'wo' || source === 'both'
  const wantEst = source === 'estimate' || source === 'both'

  const wo  = wantWo  ? await fetchWorkOrderLines(pid, woIds)       : { lines: [], available: 0, observations: 0 }
  const est = wantEst ? await fetchEstimateLines(pid, estimateIds)  : { lines: [], available: 0, observations: 0 }

  const seen = new Set(wo.lines.map(l => l._insp_id).filter(Boolean))
  const estFresh = est.lines.filter(l => !l._insp_id || !seen.has(l._insp_id))
  const lines = [...wo.lines, ...estFresh]

  return {
    lines,
    available:    wo.available + est.available,
    observations: wo.observations,
    duplicates:   est.lines.length - estFresh.length,
    unpriced:     lines.filter(l => !l.unit_price).length,
    actuals:      lines.filter(l => l._actuals).length,
  }
}

// ─── Say what was done, not what was wrong ───────────────────────────────────
// An inspection records a fault in the shorthand of somebody standing in the
// room with a phone — "Socket dead", "Other", "Needs replacement". Pulled onto
// an invoice that tells the person paying nothing, so invoice-describe reads the
// item, the room, the action and the material together and writes the line a
// landlord can actually read. It is asked for words only: it cannot add a line,
// drop one, or touch a price.
//
// This runs AFTER the lines are on screen, never as part of getting them there.
// A model call is seconds, and no one should watch a spinner to find out
// whether their invoice has anything on it. Anything that goes wrong — no key,
// no network, a line it did not answer for — leaves that line as it was pulled.
// Vague wording is worth fixing; it is not worth failing a pull over.
async function describeLines(lines) {
  const wo_item_ids       = lines.map(l => l.wo_item_id).filter(Boolean)
  const estimate_item_ids = lines.map(l => l.estimate_item_id).filter(Boolean)
  if (!wo_item_ids.length && !estimate_item_ids.length) return {}
  const { data, error } = await supabase.functions.invoke('invoice-describe', {
    body: { wo_item_ids, estimate_item_ids },
  })
  if (error) throw error
  if (!data?.ok) throw new Error(data?.error || 'Nothing came back')
  return data.descriptions || {}
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function fmtDate(str) {
  if (!str) return '—'
  return new Date(str).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

function addDays(str, n) {
  if (!str) return '—'
  const d = new Date(str)
  d.setDate(d.getDate() + n)
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

function fmt(n) { return (n || 0).toLocaleString('en-IN') }

// The document was the one surface still rendering in whatever font the OS
// supplied, so an invoice looked like a different product to the app that
// issued it. These read the app's own tokens rather than naming faces again:
// Urbanist for text, JetBrains Mono for anything you read as a number. The
// fallbacks repeat the token values, for print and for any surface that
// somehow renders without theme.css.
const SANS = "var(--font-sans, 'Urbanist', 'Poppins', sans-serif)"
const MONO = "var(--font-mono, 'JetBrains Mono', 'Fira Mono', monospace)"

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

// The new invoicing process starts here. From this day GST is inside each line
// price, nothing is added on the invoice, and a finalised invoice goes to the
// invoice log sheet. Invoices finalised before it keep what was issued.
const NEW_PROCESS_FROM = new Date('2026-12-30T00:00:00+05:30')
const underNewProcess = (inv) => !inv || inv.status === 'draft' || !inv.finalised_at || new Date(inv.finalised_at) >= NEW_PROCESS_FROM
const oneLine = (s) => (s || '').replace(/\s+/g, ' ').trim()

function pullSummary(added, source, { available = 0, observations = 0, duplicates = 0, unpriced = 0, actuals = 0 } = {}) {
  const already = Math.max(0, available - observations - duplicates - added)
  let text = `Added ${plural(added, 'line', 'lines')} from ${source === 'both' ? 'the work orders and the estimate' : source === 'estimate' ? 'the estimate' : 'the work orders'}`
  if (already > 0)     text += ` · ${already} already on this invoice`
  if (observations > 0) text += ` · ${observations} left on the work order as ${observations === 1 ? 'an observation' : 'observations'}, not billed`
  if (duplicates > 0)   text += ` · ${plural(duplicates, 'estimate line', 'estimate lines')} skipped as already covered by the work order`
  if (unpriced > 0)     text += ` · ${plural(unpriced, 'line has', 'lines have')} no cost, so price ${unpriced === 1 ? 'it' : 'them'} before sending`
  if (actuals > 0)      text += ` · ${plural(actuals, 'line is', 'lines are')} on actuals at the assumed cost — check the final amount`
  return `${text}.`
}

// The pulled lines, before any of them land: tick what belongs on this invoice.
// Actuals lines are ticked too — they were approved — but say they need a cost.
function PullReview({ review, setReview, onAdd }) {
  const { lines, picked } = review
  const toggle = (i) => setReview(r => { const p = new Set(r.picked); if (p.has(i)) p.delete(i); else p.add(i); return { ...r, picked: p } })
  const all = picked.size === lines.length
  const setAll = (on) => setReview(r => ({ ...r, picked: new Set(on ? r.lines.map((_, i) => i) : []) }))
  const actuals = lines.filter(l => l._actuals).length
  const total = lines.reduce((s, l, i) => s + (picked.has(i) ? (Number(l.qty) || 1) * (Number(l.unit_price) || 0) : 0), 0)
  return (
    <div className="inv-noprint" style={{ border: '1px solid #e2e2e2', borderRadius: 8, margin: '4px 0 14px', background: '#fafafa' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', padding: '10px 12px', borderBottom: '1px solid #ececec' }}>
        <b style={{ fontSize: 13, color: '#1a1a1a' }}>{plural(lines.length, 'line', 'lines')} found</b>
        {actuals > 0 && <span style={{ fontSize: 11.5, color: '#b26a00' }}>· {actuals} on actuals, at the assumed cost</span>}
        <button onClick={() => setAll(!all)} style={{ marginLeft: 'auto', fontSize: 12, background: 'none', border: 'none', color: '#555', cursor: 'pointer', textDecoration: 'underline' }}>{all ? 'Untick all' : 'Tick all'}</button>
      </div>
      <div style={{ maxHeight: 340, overflowY: 'auto' }}>
        {lines.map((l, i) => {
          const amt = (Number(l.qty) || 1) * (Number(l.unit_price) || 0)
          return (
            <label key={i} style={{ display: 'grid', gridTemplateColumns: '22px minmax(0,1fr) auto', gap: 10, alignItems: 'start', padding: '9px 12px', borderBottom: '1px solid #f0f0f0', cursor: 'pointer', opacity: picked.has(i) ? 1 : 0.5 }}>
              <input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} style={{ marginTop: 2, width: 16, height: 16 }} />
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 13, color: '#1a1a1a' }}>{l.description || '—'}</span>
                <span style={{ fontSize: 11, color: '#999' }}>
                  {[l.category, l.qty > 1 && `qty ${l.qty}`, l.wo_item_id ? 'verified work' : 'estimate'].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span style={{ fontFamily: MONO, fontSize: 12.5, whiteSpace: 'nowrap', textAlign: 'right', color: l._actuals || !amt ? '#b26a00' : '#1a1a1a' }}>
                {amt ? `₹${fmt(amt)}` : 'No cost'}{l._actuals && <span style={{ display: 'block', fontSize: 10.5, fontFamily: SANS }}>assumed · on actuals</span>}
              </span>
            </label>
          )
        })}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '10px 12px' }}>
        <span style={{ fontSize: 12, color: '#666' }}>{picked.size} ticked · ₹{fmt(total)}</span>
        <button onClick={() => setReview(null)} style={{ marginLeft: 'auto', fontSize: 12, color: '#555', background: '#fff', border: '1px solid #ddd', borderRadius: 6, padding: '7px 14px', cursor: 'pointer' }}>Cancel</button>
        <button onClick={onAdd} disabled={!picked.size} style={{ fontSize: 12, color: '#fff', background: picked.size ? '#1a1a1a' : '#999', border: 'none', borderRadius: 6, padding: '7px 14px', cursor: picked.size ? 'pointer' : 'default', fontWeight: 600 }}>
          Add {plural(picked.size, 'line', 'lines')}
        </button>
      </div>
    </div>
  )
}

// What a landlord needs beside each line: where the problem was and what was
// found. The line itself says what was done. Read from the estimate line or,
// for verified work, the inspection finding behind the work order item; a
// line typed by hand has neither and shows nothing.
function useLineContext(lineItems) {
  const estIds = [...new Set(lineItems.map(l => l.estimate_item_id).filter(Boolean))].sort()
  const woIds  = [...new Set(lineItems.map(l => l.wo_item_id).filter(Boolean))].sort()
  const key = estIds.join(',') + '|' + woIds.join(',')
  const [ctx, setCtx] = useState({})
  useEffect(() => {
    if (key === '|') return undefined
    let alive = true
    ;(async () => {
      const out = {}
      const shape = (r) => {
        // "Basics" is the inspection's tab for whole-home work, not a place
        const room = [r.section_name, r.area].map(x => (x || '').trim()).find(x => x && !/^(basics|custom|misc)$/i.test(x)) || ''
        const thing = (r.item_name || '').trim()
        const issue = (r.issue_description || '').trim()
        return {
          where: [room, thing && thing.toLowerCase() !== room.toLowerCase() ? thing : ''].filter(Boolean).join(' · '),
          issue: /^(functional|issues)$/i.test(issue) ? '' : issue,
        }
      }
      if (estIds.length) {
        const { data } = await supabase.from('estimate_items').select('id, section_name, area, item_name, issue_description').in('id', estIds)
        for (const r of data || []) out['e:' + r.id] = shape(r)
      }
      if (woIds.length) {
        const { data: wo } = await supabase.from('work_order_items').select('id, area, inspection_line_item_id').in('id', woIds)
        const inspIds = [...new Set((wo || []).map(w => w.inspection_line_item_id).filter(Boolean))]
        const { data: insp } = inspIds.length
          ? await supabase.from('inspection_line_items').select('id, section_name, area, item_name, issue_description').in('id', inspIds)
          : { data: [] }
        const byId = new Map((insp || []).map(r => [r.id, r]))
        for (const w of wo || []) out['w:' + w.id] = shape(byId.get(w.inspection_line_item_id) || { area: w.area })
      }
      if (alive) setCtx(out)
    })()
    return () => { alive = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return (l) => (l.wo_item_id && ctx['w:' + l.wo_item_id]) || (l.estimate_item_id && ctx['e:' + l.estimate_item_id]) || null
}

const STATUS_STYLES = {
  draft:   { bg: '#f5f5f5', color: '#888',    label: 'DRAFT' },
  sent:    { bg: '#eff6ff', color: '#3b82f6', label: 'SENT' },
  paid:    { bg: '#f0fdf4', color: '#16a34a', label: 'PAID' },
  overdue: { bg: '#fef2f2', color: '#dc2626', label: 'OVERDUE' },
}

// ─── Rate Card Modal ──────────────────────────────────────────────────────────
function RateCardModal({ onAdd, onClose }) {
  const [search, setSearch] = useState('')
  const [rates, setRates]   = useState([])

  useEffect(() => {
    supabase.from('labour_rates')
      .select('*')
      .ilike('work_type', `%${search}%`)
      .limit(20)
      .then(({ data }) => setRates(data || []))
  }, [search])

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
      onClick={onClose}
    >
      <div
        style={{ background: '#fff', borderRadius: 12, width: '100%', maxWidth: 480, maxHeight: '65vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}
        onClick={e => e.stopPropagation()}
      >
        <div style={{ padding: '16px 20px', borderBottom: '1px solid #eee' }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10, color: '#1a1a1a' }}>Add from Rate Card</div>
          <input
            autoFocus
            placeholder="Search rate card…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{ width: '100%', border: '1px solid #ddd', borderRadius: 6, padding: '8px 12px', fontSize: 13, outline: 'none', boxSizing: 'border-box' }}
          />
        </div>
        <div style={{ overflowY: 'auto', flex: 1 }}>
          {rates.length === 0 && (
            <div style={{ padding: '24px 20px', textAlign: 'center', color: '#bbb', fontSize: 12 }}>No results</div>
          )}
          {rates.map(r => (
            <div
              key={r.id}
              onClick={() => { onAdd(r); onClose() }}
              style={{ padding: '11px 20px', borderBottom: '1px solid #f5f5f5', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              onMouseEnter={e => { e.currentTarget.style.background = '#fafafa' }}
              onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 500, color: '#1a1a1a' }}>{r.work_type}</div>
                <div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{r.trade} · per {r.unit}</div>
              </div>
              <div style={{ fontFamily: MONO, fontSize: 13, color: '#1a1a1a', flexShrink: 0, marginLeft: 16 }}>₹{fmt(r.cost_per_unit)}</div>
            </div>
          ))}
        </div>
        <div style={{ padding: '10px 20px', borderTop: '1px solid #eee' }}>
          <button onClick={onClose} style={{ fontSize: 12, color: '#888', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>Cancel</button>
        </div>
      </div>
    </div>
  )
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function LandlordInvoice() {
  const { inspectionId } = useParams()
  const navigate = useNavigate()
  // A phone gets the same document, not a second one. The margins close up and
  // the panels stop sitting side by side; the seven-column table of numbers is
  // the one thing that cannot shrink, so it scrolls inside its own box rather
  // than dragging the whole invoice sideways with it.
  const isMobile = useIsMobile()
  // Seven columns of numbers on a 390px screen: the gutter inside each cell is
  // the cheapest width to give back before anything has to scroll.
  const cellX = isMobile ? 4 : 8

  const [invoice, setInvoice]       = useState(null)
  const [lineItems, setLineItems]   = useState([])
  const lineContext = useLineContext(lineItems)
  const [editing, setEditing]       = useState(false)
  const [saving, setSaving]         = useState(false)
  const [loading, setLoading]       = useState(true)
  const [noInvoice, setNoInvoice]   = useState(null)   // {pid} when this inspection has no invoice yet
  const isNewInvoice = useRef(false)
  const [error, setError]           = useState('')
  const [copied, setCopied]         = useState(false)
  const [showRateCard, setShowRateCard] = useState(false)
  const [pulling, setPulling]       = useState(false)
  const [describing, setDescribing] = useState(false)
  // Which side of the job to bill from. Work orders by default: what a vendor
  // actually did is the safer thing to put in front of a landlord.
  const [source, setSource]         = useState('wo')
  // One strip under the action bar for anything the page needs to say: what a
  // pull brought in, and why a save did not go through. A save that fails is
  // the thing this page was worst at — the line item writes were discarded
  // without a word for as long as the table was missing.
  const [notice, setNotice]         = useState(null)

  // Editable invoice fields
  const [landlordName, setLandlordName]   = useState('')
  // Held separately because it is the only thing left in Property Details now
  // that the PID has come off, and older invoices were written without it.
  const [propertyAddress, setPropertyAddress] = useState('')
  const [notes, setNotes]                 = useState('')
  // Not a choice any more. Zero on every invoice except the few issued with
  // GST before the new process, which keep printing what the landlord was sent.
  const [taxRate, setTaxRate]             = useState(0)
  // One line saying what work this invoice is for. It is the description column
  // in the invoice log sheet; drafted from the estimate, and anyone can reword it.
  const [summary, setSummary]             = useState('')
  const [summaryBusy, setSummaryBusy]     = useState(false)
  const [status, setStatus]               = useState('draft')

  // ── Load or create invoice ──
  useEffect(() => {
    if (!inspectionId) { setError('No inspection ID'); setLoading(false); return }
    loadInvoice()
  }, [inspectionId])

  async function loadInvoice() {
    setLoading(true)

    // Check if invoice already exists for this inspection
    const { data: existing } = await supabase
      .from('landlord_invoices')
      .select('*')
      .eq('inspection_id', inspectionId)
      .maybeSingle()

    if (existing) {
      applyInvoice(existing)
      const { data: items } = await supabase
        .from('landlord_invoice_items')
        .select('*')
        .eq('invoice_id', existing.id)
        .order('sl_no')
      setLineItems(items || [])
      // Invoices made before this was captured have an empty address, and with
      // the PID gone that would leave the panel blank. The inspection still
      // knows where the property is.
      if (!existing.property_address) {
        const { data: insp } = await supabase
          .from('inspections').select('config').eq('id', inspectionId).maybeSingle()
        if (insp?.config?.address) setPropertyAddress(insp.config.address)
      }
      setLoading(false)
      return
    }

    // No invoice yet. Opening this page used to create a draft on the spot,
    // which left an empty invoice on every property someone merely looked at
    // (25 of 28 on file). Now a draft is made only when someone asks for one.
    const { data: insp } = await supabase
      .from('inspections').select('pid').eq('id', inspectionId).maybeSingle()
    setNoInvoice({ pid: insp?.pid || null })
    setLoading(false)
  }

  async function createInvoice() {
    setNoInvoice(null)
    setLoading(true)
    const year = new Date().getFullYear()
    // Next number = highest this year + 1. Counting rows broke the moment a row
    // was ever removed: the count drops and the next number collides.
    const { data: last } = await supabase.from('landlord_invoices').select('invoice_number')
      .like('invoice_number', `INV-${year}-%`).order('invoice_number', { ascending: false }).limit(1)
    const lastN = parseInt(((last && last[0] && last[0].invoice_number) || '').split('-')[2], 10) || 0
    const invoiceNumber = `INV-${year}-${String(lastN + 1).padStart(4, '0')}`

    // Load inspection data
    const { data: insp } = await supabase
      .from('inspections')
      .select('pid, house_type, inspection_date, config')
      .eq('id', inspectionId)
      .single()

    const issueDate = new Date().toISOString().split('T')[0]
    const dueDate   = new Date(Date.now() + 15 * 864e5).toISOString().split('T')[0]

    // The landlord's name comes from the property (synced from the Holy Grail sheet).
    const sheetLandlord = await propertyLandlord(insp?.pid)

    const { data: newInv, error: createErr } = await supabase
      .from('landlord_invoices')
      .insert(sanitizeInvoice({
        inspection_id:    inspectionId,
        invoice_number:   invoiceNumber,
        pid:              insp?.pid || '',
        property_address: insp?.config?.address || '',
        issue_date:       issueDate,
        due_date:         dueDate,
        status:           'draft',
        tax_rate:         0,
        notes:            '',
        landlord_name:    sheetLandlord,
        landlord_email:   '',
        landlord_phone:   '',
      }))
      .select()
      .single()

    if (createErr) { setError(createErr.message); setLoading(false); return }

    // Seed from the work orders, not from the inspection. An inspection says
    // what was wrong; a verified work order says what was actually done, and
    // that is what a landlord is billed for. Opening the invoice is the one
    // click — the same pull is on a button for when more work is signed off
    // after this.
    if (insp?.pid) {
      try {
        const { lines, ...counts } = await fetchPullLines(insp.pid, 'wo')
        if (lines.length > 0) {
          const { data: createdItems, error: seedErr } = await supabase
            .from('landlord_invoice_items')
            .insert(lines.map((l, idx) => sanitizeLineItem({ ...l, invoice_id: newInv.id, sl_no: idx + 1 })))
            .select()
          if (seedErr) throw seedErr
          const seeded = createdItems || []
          setLineItems(seeded)
          setNotice({ tone: 'ok', text: pullSummary(lines.length, 'wo', counts) })
          // The lines are saved and on screen; the wording catches up.
          rewriteDescriptions(seeded.map(r => ({ ...r, _raw: r.description })))
        } else {
          setNotice({ tone: 'info', text: 'No verified work orders for this property yet, so the invoice starts empty. Add lines by hand, or pull again once work is signed off.' })
        }
      } catch (e) {
        setNotice({ tone: 'err', text: `Could not read the work orders: ${e.message}` })
      }
    }

    applyInvoice(newInv)
    isNewInvoice.current = true
    setEditing(true)
    setLoading(false)
  }

  function applyInvoice(inv) {
    setInvoice(inv)
    setLandlordName(inv.landlord_name || '')
    // An invoice drafted before the sheet sync has no landlord; offer the
    // property's. It is only a pre-fill — saved when the invoice is saved.
    if (!inv.landlord_name && inv.status === 'draft' && inv.pid) {
      propertyLandlord(inv.pid).then(n => { if (n) setLandlordName(prev => prev || n) })
    }
    setPropertyAddress(inv.property_address || '')
    setNotes(inv.notes || '')
    setTaxRate(Number(inv.tax_rate) || 0)
    setSummary(inv.summary || '')
    setStatus(inv.status || 'draft')
  }

  // ── Line item helpers ──
  function updateItem(id, field, value) {
    setLineItems(prev => prev.map(i => {
      if (i.id !== id) return i
      const next = { ...i, [field]: value }
      // The amount field holds what was typed while it is being typed. Change
      // the quantity and that keystroke is no longer the answer, so it goes and
      // the amount is derived from the rate again.
      if (field === 'qty') delete next._amountRaw
      return next
    }))
  }

  // The document shows a quantity and a line total; the rate is what those two
  // imply, and it is no longer a column. A total is also what staff actually
  // have in hand, so that is what the field takes and the per-unit price is
  // worked back out — qty × unit_price still equals the printed figure.
  function updateAmount(item, raw) {
    const qty = Number(item.qty) > 0 ? Number(item.qty) : 1
    setLineItems(prev => prev.map(i => i.id === item.id
      ? { ...i, _amountRaw: raw, unit_price: raw === '' ? 0 : Number(raw) / qty }
      : i))
  }

  function addBlankItem() {
    const maxSl = lineItems.reduce((m, i) => Math.max(m, i.sl_no || 0), 0)
    setLineItems(prev => [...prev, {
      id: `new_${Date.now()}`,
      invoice_id: invoice?.id,
      sl_no: maxSl + 1,
      description: '',
      category: '',
      qty: 1,
      unit: 'job',
      unit_price: 0,
    }])
  }

  function addFromRateCard(rate) {
    const maxSl = lineItems.reduce((m, i) => Math.max(m, i.sl_no || 0), 0)
    setLineItems(prev => [...prev, {
      id: `new_${Date.now()}`,
      invoice_id: invoice?.id,
      sl_no: maxSl + 1,
      description: rate.work_type,
      category: rate.trade || '',
      qty: 1,
      unit: rate.unit || 'job',
      unit_price: rate.cost_per_unit || 0,
    }])
  }

  function removeItem(id) {
    setLineItems(prev => prev.filter(i => i.id !== id))
  }

  // The pulled lines waiting to be ticked in or out. { lines, counts, source, picked: Set<index> }
  const [review, setReview] = useState(null)
  function addReviewed() {
    if (!review) return
    const chosen = review.lines.filter((_, i) => review.picked.has(i))
    const left = review.lines.length - chosen.length
    setReview(null)
    if (!chosen.length) { setNotice({ tone: 'info', text: 'Nothing added.' }); return }
    const maxSl = lineItems.reduce((m, i) => Math.max(m, i.sl_no || 0), 0)
    const stamp = Date.now()
    const added = chosen.map((l, idx) => ({ ...l, id: `new_${stamp}_${idx}`, invoice_id: invoice.id, sl_no: maxSl + idx + 1 }))
    setLineItems(prev => [...prev, ...added])
    setEditing(true)
    // lines left unticked aren't "already on this invoice" — take them out of what was available
    const counts = { ...review.counts, available: review.counts.available - left, unpriced: chosen.filter(l => !l.unit_price).length, actuals: chosen.filter(l => l._actuals).length }
    setNotice({ tone: 'ok', text: `${pullSummary(chosen.length, review.source, counts).replace(/\.$/, '')}${left ? ` · ${left} left out` : ''}. Save to keep them.` })
    rewriteDescriptions(added)
  }

  // Pull again after the first time. Only work that is not already billed comes
  // in, so this is safe to press whenever another trade is signed off — lines
  // you typed by hand and prices you corrected are left exactly as they are.
  async function pullFromWorkOrders() {
    if (!invoice?.pid) { setNotice({ tone: 'err', text: 'This invoice has no PID on it, so there are no work orders to look up.' }); return }
    setPulling(true)
    setNotice(null)
    try {
      const { lines, ...counts } = await fetchPullLines(invoice.pid, source, {
        woIds:       new Set(lineItems.map(i => i.wo_item_id).filter(Boolean)),
        estimateIds: new Set(lineItems.map(i => i.estimate_item_id).filter(Boolean)),
      })

      if (counts.available === 0) {
        setNotice({ tone: 'info', text: source === 'estimate'
          ? 'Nothing approved on this property’s estimate yet.'
          : 'No verified work orders for this property yet. Items appear here once a vendor has done the work and it has been signed off.' })
        return
      }
      if (lines.length === 0) {
        setNotice({ tone: 'info', text: `Nothing new to add. ${pullSummary(0, source, counts)}` })
        return
      }

      // Nothing lands until it has been looked at: every pulled line is listed,
      // ticked, and only the ticked ones are added.
      setReview({ lines, counts, source, picked: new Set(lines.map((_, i) => i)) })
    } catch (e) {
      setNotice({ tone: 'err', text: `Could not read the work orders: ${e.message}` })
    } finally {
      setPulling(false)
    }
  }

  // Replaces the pulled wording with something a landlord can read, in place,
  // once it comes back. A line whose description no longer matches what was
  // pulled has been edited by hand since, and a person's wording wins over a
  // model's — so it is left alone.
  async function rewriteDescriptions(pulled) {
    if (!pulled?.length) return
    setDescribing(true)
    try {
      const written = await describeLines(pulled)
      // Counted from what came back, not inside the state updater — that runs
      // when React chooses to, and twice in development.
      const key = l => l.wo_item_id || l.estimate_item_id
      const changed = pulled.filter(p => written[key(p)]).length
      const unclear = pulled.filter(p => written[key(p)]?.confidence === 'low').length
      setLineItems(prev => prev.map(i => {
        const w = written[key(i)] || null
        // A description that no longer matches what was pulled has been edited
        // by hand since; a person's wording beats a model's.
        if (!w || (i._raw && i.description !== i._raw)) return i
        return { ...i, description: w.description, unclear: w.confidence === 'low' }
      }))
      if (changed) {
        let text = `${plural(changed, 'description', 'descriptions')} rewritten from what the work orders record.`
        if (unclear > 0) text += ` ${plural(unclear, 'line was', 'lines were')} logged without an action, so the wording is thin — read ${unclear === 1 ? 'it' : 'them'} before sending.`
        setNotice(n => ({ tone: n?.tone === 'err' ? 'err' : 'ok', text: `${n?.text ? `${n.text} ` : ''}${text} Save to keep them.` }))
      }
    } catch (e) {
      // Not a failure of the pull. The lines are there; only the wording is the
      // inspector's rather than the invoice's.
      setNotice(n => ({
        tone: n?.tone === 'err' ? 'err' : 'info',
        text: `${n?.text ? `${n.text} ` : ''}Descriptions are as the inspection recorded them — ${e.message}`,
      }))
    } finally {
      setDescribing(false)
    }
  }

  // ── Finalise ──
  // A draft isn't invoicing: the journey and the close check only count a
  // final invoice (sent / paid / overdue) with lines. This is the one step
  // that makes it final — and the way back, if something needs changing.
  const [finalising, setFinalising] = useState(false)
  async function setFinal(final) {
    if (!invoice?.id) return
    if (final && lineItems.filter(l => (l.description || '').trim() || Number(l.unit_price || 0)).length === 0) {
      setNotice({ tone: 'err', text: 'Add at least one line before finalising.' }); return
    }
    // A ₹0 invoice (or ₹0 line) is allowed — sometimes the landlord owes
    // nothing. It's often an actuals cost nobody filled in, though, so say
    // which lines and ask once rather than refuse.
    const zero = lineItems.map((l, i) => [i + 1, (Number(l.qty) || 1) * (Number(l.unit_price) || 0)]).filter(([, a]) => !a).map(([n]) => String(n).padStart(2, '0'))
    if (final && zero.length) {
      const all = zero.length === lineItems.length
      const msg = all
        ? 'This invoice totals ₹0. Finalise it at ₹0?'
        : `Line${zero.length > 1 ? 's' : ''} ${zero.join(', ')} ${zero.length > 1 ? 'are' : 'is'} at ₹0. Finalise anyway?`
      if (!window.confirm(msg)) return
    }
    setFinalising(true)
    const next = final ? 'sent' : 'draft'
    // The description goes with it. Left empty, the database writes one from
    // the estimate as the invoice turns final, so the sheet row never has a gap.
    const patch = { status: next, updated_at: new Date().toISOString() }
    if (final) patch.summary = oneLine(summary) || null
    // the database stamps finalised_at / finalised_by; read them back
    const { data: row, error: fErr } = await supabase.from('landlord_invoices').update(patch).eq('id', invoice.id)
      .select('finalised_at, finalised_by, finalised_estimated, summary, sheet_logged_at').maybeSingle()
    setFinalising(false)
    if (fErr) { setNotice({ tone: 'err', text: `Couldn’t ${final ? 'finalise' : 'reopen'} — ${fErr.message}` }); return }
    setStatus(next); setInvoice(i => ({ ...i, status: next, ...(row || {}) }))
    if (row && row.summary != null) setSummary(row.summary)
    setNotice({ tone: 'ok', text: final ? 'Finalised — this counts as invoiced, and the property can now be closed. It reaches the invoice log sheet within 5 minutes.' : 'Back to draft — the property can’t close until it’s final again. Its row in the invoice log sheet stays as it is until then.' })
  }

  // ── The one-line description ──
  // Saved on its own, the moment it is left, so it never waits on the lines.
  async function saveSummary(text) {
    if (!invoice?.id) return
    const clean = oneLine(text)
    setSummary(clean)
    if (clean === oneLine(invoice.summary)) return
    const { error: sErr } = await supabase.from('landlord_invoices').update({ summary: clean || null }).eq('id', invoice.id)
    if (sErr) { setNotice({ tone: 'err', text: `Couldn’t save the description — ${sErr.message}` }); return }
    setInvoice(i => ({ ...i, summary: clean || null }))
  }

  async function draftSummary() {
    if (!invoice?.id) return
    setSummaryBusy(true)
    const { data, error: dErr } = await supabase.rpc('landlord_invoice_summary_draft', { p_invoice_id: invoice.id })
    setSummaryBusy(false)
    if (dErr) { setNotice({ tone: 'err', text: `Couldn’t write the description — ${dErr.message}` }); return }
    if (!data) { setNotice({ tone: 'info', text: 'Nothing to describe yet. This property has no approved estimate lines and the invoice has no lines.' }); return }
    saveSummary(data)
  }

  // ── Save ──
  async function handleSave() {
    if (!invoice) return
    setSaving(true)
    try {
      const sub = lineItems.reduce((s, i) => s + (Number(i.qty) || 1) * (Number(i.unit_price) || 0), 0)
      const tax = sub * (Number(taxRate) / 100)   // zero, unless issued with GST before the new process

      const numbered = lineItems.map((item, idx) => sanitizeLineItem({
        sl_no:       idx + 1,
        description: item.description || '',
        category:    item.category || '',
        qty:         Number(item.qty) || 1,
        unit:        item.unit || 'job',
        unit_price:  Number(item.unit_price) || 0,
        // Kept through the rewrite, or a re-pull would bill the same job twice.
        wo_item_id:       item.wo_item_id || null,
        estimate_item_id: item.estimate_item_id || null,
      }))

      // One statement, one transaction. Rewriting the lines used to be a delete
      // followed by an insert, so anything that failed in between left the
      // invoice with no lines at all and the work only still on screen. The
      // function also updates the header and derives the totals from the lines
      // it just wrote, so a stored total cannot describe a line that is not
      // there.
      const { data: saved, error: saveErr } = await supabase.rpc('landlord_invoice_save', {
        p_invoice_id:       invoice.id,
        p_landlord_name:    landlordName,
        p_property_address: propertyAddress,
        p_notes:            notes,
        p_tax_rate:         Number(taxRate) || 0,
        p_status:           status,
        p_items:            numbered,
      })
      if (saveErr) throw saveErr

      setLineItems([...(saved || [])].sort((a, b) => (a.sl_no || 0) - (b.sl_no || 0)))
      setInvoice(prev => (prev ? { ...prev, subtotal: Math.round(sub), tax_amount: Math.round(tax), total: Math.round(sub + tax) } : prev))

      if (isNewInvoice.current && invoice?.pid) {
        advanceStage(supabase, invoice.pid, 'invoice_created', null)
        isNewInvoice.current = false
      }
      setNotice(null)
      setEditing(false)
    } catch (err) {
      console.error('Save error:', err)
      setNotice({ tone: 'err', text: `Save failed: ${err.message}. Nothing on screen has been lost — fix the problem and press Save again.` })
    } finally {
      setSaving(false)
    }
  }

  // ── Share / Copy ──
  // The route takes an inspection id, not an invoice id. Sharing invoice.id
  // sent the reader to a URL that matched no invoice, and the page's
  // load-or-create then minted a fresh one — a duplicate per click.
  const shareUrl = invoice?.inspection_id ? `${window.location.origin}/invoice/${invoice.inspection_id}` : ''

  async function handleCopyLink() {
    if (!shareUrl) return
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(shareUrl); setCopied(true); setTimeout(() => setCopied(false), 2000); return } catch (_) {}
    }
    const ta = document.createElement('textarea')
    ta.value = shareUrl
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0'
    document.body.appendChild(ta); ta.focus(); ta.select()
    try { document.execCommand('copy'); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch (e) { console.error(e) }
    document.body.removeChild(ta)
  }

  // ── Totals ──
  const subtotal  = lineItems.reduce((s, i) => s + (Number(i.qty) || 1) * (Number(i.unit_price) || 0), 0)
  const taxAmount = subtotal * (Number(taxRate) / 100)
  const total     = subtotal + taxAmount

  // ── Loading / Error states ──
  // No invoice yet: say so, and make one only on purpose.
  if (noInvoice && !loading) return (
    <div style={{ minHeight: '100svh', background: '#f4f4f2', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, fontFamily: 'var(--font-sans, Poppins, sans-serif)' }}>
      <div style={{ maxWidth: 420, width: '100%', background: '#fff', border: '1px solid #e4e4e0', borderRadius: 12, padding: 28, textAlign: 'center' }}>
        <div style={{ fontSize: 17, fontWeight: 700, color: '#1a1a1a' }}>No invoice yet{noInvoice.pid ? ` for PID ${noInvoice.pid}` : ''}</div>
        <div style={{ fontSize: 13, color: '#666', marginTop: 8, lineHeight: 1.6 }}>
          Creating one starts a draft with the property's verified work-order lines and the landlord's name already filled in.
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 20, flexWrap: 'wrap' }}>
          <button type="button" onClick={() => navigate(noInvoice.pid ? `/properties/${noInvoice.pid}` : -1)}
            style={{ minHeight: 40, padding: '0 16px', borderRadius: 8, border: '1px solid #ddd', background: '#fff', color: '#444', fontSize: 13, cursor: 'pointer' }}>Back</button>
          <button type="button" onClick={createInvoice}
            style={{ minHeight: 40, padding: '0 18px', borderRadius: 8, border: 'none', background: '#1a1a1a', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Create invoice</button>
        </div>
      </div>
    </div>
  )

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100dvh', fontFamily: SANS, color: '#888', fontSize: 14 }}>
      Loading invoice…
    </div>
  )

  if (error) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100dvh', fontFamily: SANS, color: '#c00', fontSize: 14 }}>
      {error}
    </div>
  )

  const st = STATUS_STYLES[status] || STATUS_STYLES.draft

  return (
    <div style={{ minHeight: '100dvh', background: '#f0f0f0', fontFamily: SANS, color: '#1a1a1a' }}>
      <style>{`
        *, *::before, *::after { box-sizing: border-box; }
        .inv-input { border: none; border-bottom: 1px solid #ddd; background: transparent; outline: none; font-family: inherit; font-size: inherit; color: #1a1a1a; padding: 2px 0; width: 100%; }
        .inv-input:focus { border-bottom-color: #1a1a1a; }
        .inv-input-num { text-align: right; font-family: var(--font-mono, 'JetBrains Mono', 'Fira Mono', monospace); }
        .rc-row:hover { background: #fafafa !important; }
        .inv-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
        @media print {
          .invoice-action-bar { display: none !important; }
          .invoice-share-bar  { display: none !important; }
          .invoice-notice     { display: none !important; }
          .inv-noprint        { display: none !important; }
          body { background: #fff !important; }
          .invoice-document { box-shadow: none !important; border: none !important; margin: 0 !important; max-width: 100% !important; }
          .inv-table-wrap { overflow-x: visible !important; }
        }
      `}</style>

      {/* ── ACTION BAR ── */}
      <div className="invoice-action-bar" style={{ display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'center', padding: isMobile ? '10px 14px' : '12px 24px', background: '#fff', borderBottom: '1px solid #e8e8e8', position: 'sticky', top: 0, zIndex: 100 }}>
        <button
          onClick={() => navigate(-1)}
          style={{ fontSize: 13, color: '#555', background: 'none', border: 'none', cursor: 'pointer', padding: '6px 0', display: 'flex', alignItems: 'center', gap: 4 }}
        >
          ← Back
        </button>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {editing ? (
            <>
              <button onClick={() => setEditing(false)} style={{ padding: '7px 14px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', color: '#555', cursor: 'pointer', fontSize: 12 }}>
                Preview
              </button>
              <button onClick={handleSave} disabled={saving} style={{ padding: '7px 16px', border: 'none', borderRadius: 6, background: '#1a1a1a', color: '#fff', cursor: saving ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 600, opacity: saving ? 0.7 : 1 }}>
                {saving ? 'Saving…' : 'Save'}
              </button>
            </>
          ) : (
            <>
              <button onClick={() => setEditing(true)} style={{ padding: '7px 14px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', color: '#555', cursor: 'pointer', fontSize: 12 }}>
                ✏ Edit
              </button>
              {status === 'draft'
                ? <button onClick={() => setFinal(true)} disabled={finalising} style={{ padding: '7px 14px', border: 'none', borderRadius: 6, background: '#5e8a6e', color: '#fff', cursor: finalising ? 'wait' : 'pointer', fontSize: 12, fontWeight: 700 }}>
                    {finalising ? 'Finalising…' : '✓ Finalise invoice'}
                  </button>
                : <button onClick={() => setFinal(false)} disabled={finalising} title="Back to draft to change it" style={{ padding: '7px 14px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', color: '#888', cursor: finalising ? 'wait' : 'pointer', fontSize: 12 }}>
                    ↺ Back to draft
                  </button>}
              <button onClick={() => window.print()} style={{ padding: '7px 14px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', color: '#555', cursor: 'pointer', fontSize: 12 }}>
                ⬇ PDF
              </button>
              <button onClick={handleCopyLink} style={{ padding: '7px 14px', border: '1px solid #1a1a1a', borderRadius: 6, background: '#1a1a1a', color: '#fff', cursor: 'pointer', fontSize: 12 }}>
                {copied ? '✓ Copied!' : '↗ Share'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* ── FINALISED ── when, and by whom; an estimate is said to be one */}
      {!loading && invoice && status !== 'draft' && invoice.finalised_at && (
        <div className="inv-noprint" style={{ maxWidth: 860, margin: '10px auto 0', padding: isMobile ? '0 14px' : '0 24px' }}>
          <div style={{ fontSize: 12, lineHeight: 1.5, color: '#5e8a6e', fontFamily: 'var(--font-mono, monospace)' }}
            title={invoice.finalised_estimated ? 'Finalised before Pulse recorded the moment — this date is a best estimate (last change, or the issue date for imported invoices).' : ''}>
            ✓ Finalised {invoice.finalised_estimated ? '~ ' : ''}{new Date(invoice.finalised_at).toLocaleString('en-IN', invoice.finalised_estimated ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}
            {invoice.finalised_by && invoice.finalised_by !== 'system' ? ` · by ${invoice.finalised_by.split('@')[0]}` : ''}
            {invoice.finalised_estimated ? <span style={{ color: '#999' }}> · estimated</span> : null}
          </div>
        </div>
      )}

      {/* ── DRAFT ── a draft isn't invoicing yet; say so where it can be fixed */}
      {!loading && invoice && status === 'draft' && (
        <div className="inv-noprint" style={{ maxWidth: 860, margin: '10px auto 0', padding: isMobile ? '0 14px' : '0 24px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12.5, lineHeight: 1.5, borderRadius: 6, padding: '9px 13px', background: '#fbf6ec', border: '1px solid #ead9b5', color: '#7a5a1c' }}>
            <span style={{ flex: '1 1 260px' }}><b>Draft.</b> It doesn’t count as invoiced yet, and the property can’t be closed until it’s final. Check the lines, then finalise.</span>
            {!editing && <button onClick={() => setFinal(true)} disabled={finalising} style={{ padding: '6px 12px', border: 'none', borderRadius: 6, background: '#5e8a6e', color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>{finalising ? 'Finalising…' : '✓ Finalise'}</button>}
          </div>
        </div>
      )}

      {/* ── DESCRIPTION ── one line for the invoice log sheet; never printed */}
      {!loading && invoice && underNewProcess(invoice) && (
        <div className="inv-noprint" style={{ maxWidth: 860, margin: '10px auto 0', padding: isMobile ? '0 14px' : '0 24px' }}>
          <div style={{ background: '#fff', border: '1px solid #e5e5e5', borderRadius: 6, padding: '10px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
              <label htmlFor="inv-summary" style={{ fontSize: 12, fontWeight: 600, color: '#1a1a1a' }}>Invoice description</label>
              <span style={{ fontSize: 11.5, color: '#888' }}>One line on the work done. It goes to the invoice log sheet, not on the invoice.</span>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input id="inv-summary" value={summary} onChange={e => setSummary(e.target.value)} onBlur={e => saveSummary(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                placeholder="Left empty, it is written from the estimate when you finalise"
                style={{ flex: '1 1 260px', minWidth: 0, minHeight: 36, border: '1px solid #ddd', borderRadius: 6, padding: '6px 10px', fontSize: 13, fontFamily: 'inherit', color: '#1a1a1a', outline: 'none' }} />
              <button type="button" onClick={draftSummary} disabled={summaryBusy}
                style={{ minHeight: 36, padding: '0 12px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', color: '#555', cursor: summaryBusy ? 'wait' : 'pointer', fontSize: 12, whiteSpace: 'nowrap' }}>
                {summaryBusy ? 'Writing…' : summary ? 'Rewrite from estimate' : 'Write from estimate'}
              </button>
            </div>
            {status !== 'draft' && (
              <div style={{ fontSize: 11.5, marginTop: 7, color: invoice.sheet_logged_at ? '#5e8a6e' : '#8a6d1c' }}>
                {invoice.sheet_logged_at
                  ? `✓ In the invoice log sheet since ${new Date(invoice.sheet_logged_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}. A change here updates its row.`
                  : 'Not in the invoice log sheet yet. The sheet picks up finalised invoices every 5 minutes.'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── NOTICE ── */}
      {notice && (
        <div className="invoice-notice" style={{ maxWidth: 860, margin: '10px auto 0', padding: isMobile ? '0 14px' : '0 24px' }}>
          <div style={{
            display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 12, lineHeight: 1.55, borderRadius: 6, padding: '9px 13px',
            background: notice.tone === 'err' ? '#fef2f2' : notice.tone === 'ok' ? '#f0fdf4' : '#f7f7f7',
            border: `1px solid ${notice.tone === 'err' ? '#f6cfcf' : notice.tone === 'ok' ? '#c9ebd5' : '#e5e5e5'}`,
            color: notice.tone === 'err' ? '#a32222' : notice.tone === 'ok' ? '#166534' : '#666',
          }}>
            <span style={{ flexShrink: 0 }}>{notice.tone === 'err' ? '⚠' : notice.tone === 'ok' ? '✓' : 'ℹ'}</span>
            <span style={{ flex: 1 }}>{notice.text}</span>
            <button onClick={() => setNotice(null)} aria-label="Dismiss" style={{ background: 'none', border: 'none', color: 'inherit', opacity: 0.5, cursor: 'pointer', fontSize: 15, lineHeight: 1, padding: 0, flexShrink: 0 }}>×</button>
          </div>
        </div>
      )}

      {/* ── SHARE BAR ── */}
      {!editing && shareUrl && (
        <div className="invoice-share-bar" style={{ maxWidth: 860, margin: '10px auto 0', padding: isMobile ? '0 14px' : '0 24px' }}>
          <div style={{ background: '#fff', border: '1px solid #e5e5e5', borderRadius: 6, padding: '8px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: '#999' }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginRight: 12 }}>🔗 {shareUrl}</span>
            <button onClick={handleCopyLink} style={{ color: copied ? '#16a34a' : '#1a1a1a', background: 'none', border: 'none', cursor: 'pointer', fontSize: 11, whiteSpace: 'nowrap', flexShrink: 0, fontWeight: copied ? 600 : 400 }}>
              {copied ? '✓ Copied!' : 'Copy link'}
            </button>
          </div>
        </div>
      )}

      {/* ── INVOICE DOCUMENT ── */}
      <div className="invoice-document" style={{ maxWidth: 860, margin: isMobile ? '12px 0 48px' : '16px auto 60px', background: '#fff', border: '1px solid #e0e0e0', borderLeft: isMobile ? 'none' : '1px solid #e0e0e0', borderRight: isMobile ? 'none' : '1px solid #e0e0e0', boxShadow: '0 2px 20px rgba(0,0,0,0.06)' }}>

        {/* ── TOP: Branding + Invoice title ── */}
        <div style={{ padding: isMobile ? '24px 18px 20px' : '40px 48px 32px', borderBottom: '2px solid #1a1a1a', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <FlentWordmark height={30} variant="dark" style={{ marginBottom: 6 }} />
            {/* One definition of the entity, in src/utils/company.js — the
                three hand-written copies this replaced had already drifted. */}
            <div style={{ fontSize: 12, color: '#666', lineHeight: 1.7, marginTop: 2, maxWidth: 360 }}>
              <span style={{ color: '#1a1a1a', fontWeight: 600 }}>{COMPANY.legal_name}</span><br />
              {COMPANY.address_line}<br />
              {COMPANY.city}, {COMPANY.state} {COMPANY.pincode}<br />
              <span style={{ fontFamily: MONO, fontSize: 11, color: '#888' }}>GSTIN: {COMPANY.gstin}</span>
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 28, fontWeight: 800, letterSpacing: '0.08em', color: '#1a1a1a', marginBottom: 8 }}>INVOICE</div>
            <div style={{ fontFamily: MONO, fontSize: 14, color: '#555', marginBottom: 8 }}>{invoice?.invoice_number}</div>
            <span style={{ display: 'inline-block', padding: '3px 12px', borderRadius: 4, background: st.bg, color: st.color, fontSize: 11, fontWeight: 700, letterSpacing: '0.06em' }}>
              {editing ? (
                <select value={status} onChange={e => setStatus(e.target.value)} style={{ background: 'transparent', border: 'none', color: st.color, fontWeight: 700, fontSize: 11, letterSpacing: '0.06em', cursor: 'pointer', outline: 'none' }}>
                  {Object.entries(STATUS_STYLES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
              ) : st.label}
            </span>
          </div>
        </div>

        {/* ── BILL TO ── */}
        {/* The name and the address of the property the work was done at, one
            under the other. Property Details had held nothing else since the
            PID came off, so a second panel for a heading alone went with it. */}
        <div style={{ padding: isMobile ? '20px 18px' : '24px 48px', borderBottom: '1px solid #e8e8e8' }}>
          <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#999', marginBottom: 12 }}>Bill To</div>
          {editing ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 420 }}>
              <input className="inv-input" placeholder="Landlord name" value={landlordName} onChange={e => setLandlordName(e.target.value)} style={{ fontSize: 14, fontWeight: 600 }} />
              <input className="inv-input" placeholder="Property address" value={propertyAddress} onChange={e => setPropertyAddress(e.target.value)} style={{ fontSize: 13, color: '#555' }} />
            </div>
          ) : (
            <div style={{ fontSize: 13, color: '#1a1a1a', lineHeight: 1.7, maxWidth: 420 }}>
              <div style={{ fontWeight: 600 }}>{landlordName || <span style={{ color: '#bbb' }}>—</span>}</div>
              {propertyAddress && <div style={{ color: '#555', marginTop: 2 }}>{propertyAddress}</div>}
            </div>
          )}
        </div>

        {/* ── DATE STRIP ── */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', borderBottom: '1px solid #e8e8e8' }}>
          {[
            { label: 'Invoice Date', val: fmtDate(invoice?.issue_date) },
            { label: 'Due Date',     val: addDays(invoice?.issue_date, 15) },
            { label: 'Status',       val: st.label, color: st.color },
          ].map(({ label, val, color }, i) => (
            <div key={label} style={{ padding: isMobile ? '12px' : '14px 48px', borderRight: i < 2 ? '1px solid #e8e8e8' : 'none' }}>
              <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#999', marginBottom: 4 }}>{label}</div>
              <div style={{ fontSize: 13, color: color || '#1a1a1a', fontWeight: color ? 600 : 400 }}>{val}</div>
            </div>
          ))}
        </div>

        {/* ── LINE ITEMS TABLE ── */}
        <div style={{ padding: isMobile ? '0 18px 0' : '0 48px 0' }}>
          <HashScroll ready={lineItems.length > 0} prefix="inv-" />
          <div className="inv-table-wrap">
          <table style={{ width: '100%', minWidth: isMobile && lineItems.length > 0 ? 440 : undefined, borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid #1a1a1a' }}>
                {['Sl', 'Work done', 'Category', 'Qty', 'Amount', ...(editing ? [''] : [])].map(h => (
                  <th key={h} style={{ padding: `12px ${cellX}px`, textAlign: h === 'Amount' ? 'right' : h === 'Qty' ? 'center' : 'left', fontSize: 9, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#999', whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lineItems.map((item, idx) => {
                const amount = (Number(item.qty) || 1) * (Number(item.unit_price) || 0)
                return (
                  <Fragment key={item.id}>
                  <tr id={`inv-${item.id}`} style={{ borderBottom: '1px solid #f0f0f0', scrollMarginTop: 96 }}>
                    <td
                      title={editing && item.wo_item_id
                        ? (item.unclear
                            ? 'Pulled from verified work, but the inspection recorded no action — check the wording'
                            : 'Pulled from verified work — removing it here does not touch the work order')
                        : undefined}
                      style={{ padding: `10px ${cellX}px`, color: '#bbb', fontFamily: MONO, fontSize: 12, whiteSpace: 'nowrap' }}
                    >
                      {String(idx + 1).padStart(2, '0')}
                      {/* Only while editing: on the landlord's copy a marker
                          for where a line came from is noise. */}
                      {editing && item.wo_item_id && <span style={{ color: item.unclear ? '#c8963e' : '#16a34a', marginLeft: 3 }}>•</span>}
                    </td>
                    <td style={{ padding: `10px ${cellX}px`, maxWidth: 240 }}>
                      {editing
                        ? <input className="inv-input" value={item.description} onChange={e => updateItem(item.id, 'description', e.target.value)} />
                        : <span style={{ color: '#1a1a1a' }}>{item.description || '—'}</span>}
                      {(() => {
                        const c0 = lineContext(item)
                        if (!c0) return null
                        // an issue that only repeats the line says nothing new
                        const d = (item.description || '').toLowerCase(), iss = (c0.issue || '').toLowerCase()
                        const c = { ...c0, issue: iss && (d.includes(iss) || iss.includes(d)) ? '' : c0.issue }
                        if (!c.where && !c.issue) return null
                        return (
                          <div style={{ fontSize: 11, color: '#888', marginTop: 3, lineHeight: 1.45 }}>
                            {c.where && <span style={{ color: '#666' }}>{c.where}</span>}
                            {c.where && c.issue && ' — '}
                            {c.issue && <span>found: {c.issue}</span>}
                          </div>
                        )
                      })()}
                      {editing && (item._actuals || !amount) && (
                        <div className="inv-noprint" style={{ fontSize: 11, color: '#b26a00', marginTop: 4 }}>
                          {item._actuals ? (amount ? 'On actuals — assumed cost; change it to the final amount' : 'On actuals — enter the final cost') : 'No amount yet'}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: `10px ${cellX}px` }}>
                      {editing
                        ? <input className="inv-input" value={item.category} onChange={e => updateItem(item.id, 'category', e.target.value)} style={{ width: 90 }} />
                        : <span style={{ fontSize: 11, color: '#888', background: '#f5f5f5', padding: '2px 8px', borderRadius: 3 }}>{item.category || '—'}</span>}
                    </td>
                    <td style={{ padding: `10px ${cellX}px`, textAlign: 'center' }}>
                      {editing
                        ? <input className="inv-input inv-input-num" type="number" value={item.qty} onChange={e => updateItem(item.id, 'qty', e.target.value)} style={{ width: 48 }} />
                        : <span>{item.qty}</span>}
                    </td>
                    <td style={{ padding: `10px ${cellX}px`, textAlign: 'right', fontFamily: MONO, fontWeight: 600, color: '#1a1a1a' }}>
                      {editing
                        ? <input className="inv-input inv-input-num" type="number" value={item._amountRaw ?? (amount || '')} onChange={e => updateAmount(item, e.target.value)} placeholder="0" style={{ width: 96 }} />
                        : `₹${fmt(amount)}`}
                    </td>
                    {editing && (
                      <td style={{ padding: `10px ${cellX}px`, textAlign: 'center' }}>
                        <button onClick={() => removeItem(item.id)} title="Remove this line" aria-label={`Remove line ${idx + 1}`}
                          style={{ width: 28, height: 28, background: '#fff', border: '1px solid #e2e2e2', borderRadius: 6, color: '#888', fontSize: 15, cursor: 'pointer', lineHeight: 1 }}
                          onMouseEnter={e => { e.currentTarget.style.color = '#c00'; e.currentTarget.style.borderColor = '#f0c4c4' }}
                          onMouseLeave={e => { e.currentTarget.style.color = '#888'; e.currentTarget.style.borderColor = '#e2e2e2' }}
                        >×</button>
                      </td>
                    )}
                  </tr>
                  </Fragment>
                )
              })}
              {lineItems.length === 0 && (
                <tr>
                  <td colSpan={editing ? 6 : 5} style={{ padding: '30px 8px', textAlign: 'center', color: '#bbb', fontSize: 12.5, lineHeight: 1.7 }}>
                    Nothing on this invoice yet.<br />
                    {editing
                      ? 'Pull from this property’s work orders or its approved estimate, or add a line by hand.'
                      : 'Press Edit to pull the verified work from this property’s work orders.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>

          {/* Add buttons (edit mode) */}
          {editing && (
            <div style={{ display: 'flex', gap: 10, padding: '14px 8px', flexWrap: 'wrap', alignItems: 'center' }}>
              {/* What to bill from. Named rather than iconised: pulling the
                  wrong side of a job is not a mistake you notice by eye. */}
              <div role="group" aria-label="Pull from" style={{ display: 'inline-flex', border: '1px solid #ddd', borderRadius: 6, overflow: 'hidden' }}>
                {Object.entries(SOURCES).map(([k, v]) => (
                  <button
                    key={k}
                    onClick={() => setSource(k)}
                    title={v.note}
                    aria-pressed={source === k}
                    style={{
                      fontSize: 11.5, padding: '6px 11px', cursor: 'pointer', border: 'none',
                      borderLeft: k === 'wo' ? 'none' : '1px solid #ddd',
                      background: source === k ? '#1a1a1a' : '#fff',
                      color: source === k ? '#fff' : '#666',
                      fontWeight: source === k ? 600 : 400,
                    }}
                  >{v.label}</button>
                ))}
              </div>
              <button onClick={pullFromWorkOrders} disabled={pulling} style={{ fontSize: 12, color: '#fff', background: '#1a1a1a', border: '1px solid #1a1a1a', borderRadius: 6, padding: '6px 14px', cursor: pulling ? 'wait' : 'pointer', opacity: pulling ? 0.7 : 1, fontWeight: 600 }}>
                {pulling ? 'Reading…' : describing ? 'Writing descriptions…' : '↻ Pull'}
              </button>
              <button onClick={addBlankItem} style={{ fontSize: 12, color: '#555', background: 'none', border: '1px dashed #ddd', borderRadius: 6, padding: '6px 14px', cursor: 'pointer' }}>
                + Add Item
              </button>
              <button onClick={() => setShowRateCard(true)} style={{ fontSize: 12, color: '#1a1a1a', background: 'none', border: '1px dashed #1a1a1a', borderRadius: 6, padding: '6px 14px', cursor: 'pointer' }}>
                + Add from Rate Card
              </button>
            </div>
          )}

          {editing && review && (
            <PullReview review={review} setReview={setReview} onAdd={addReviewed} />
          )}

          {/* Totals */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '16px 0 0', borderTop: '1px solid #e8e8e8', marginTop: editing ? 0 : 0 }}>
            <div style={{ width: 280, maxWidth: '100%' }}>
              {/* With nothing added on top, a subtotal would only repeat the total */}
              {Number(taxRate) > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: 13 }}>
                  <span style={{ color: '#666' }}>Subtotal</span>
                  <span style={{ fontFamily: MONO }}>₹{fmt(subtotal)}</span>
                </div>
              )}
              {/* Only on an invoice issued with GST before the new process. It
                  shows what was sent and cannot be changed. */}
              {Number(taxRate) > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: 13 }}>
                  <span style={{ color: '#666' }}>GST {Number(taxRate)}%</span>
                  <span style={{ fontFamily: MONO }}>₹{fmt(Math.round(taxAmount))}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0 16px', borderTop: '2px solid #1a1a1a', marginTop: 6 }}>
                <span style={{ fontWeight: 700, fontSize: 14, letterSpacing: '0.04em' }}>TOTAL</span>
                <span style={{ fontFamily: MONO, fontSize: 18, fontWeight: 700 }}>₹{fmt(Math.round(total))}</span>
              </div>
            </div>
          </div>
        </div>

        {/* ── NOTES ── */}
        <div style={{ padding: isMobile ? '0 18px 28px' : '0 48px 32px' }}>
          <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#999', marginBottom: 8 }}>Notes</div>
          {editing
            ? <textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Add notes for the landlord…" rows={3} style={{ width: '100%', border: '1px solid #e0e0e0', borderRadius: 6, padding: '10px 12px', fontSize: 13, fontFamily: 'inherit', resize: 'vertical', outline: 'none', color: '#1a1a1a' }} />
            : <div style={{ fontSize: 13, color: notes ? '#555' : '#bbb', lineHeight: 1.7 }}>{notes || 'No notes'}</div>}
        </div>

        {/* ── TERMS ── */}
        <div style={{ padding: isMobile ? '18px 18px 28px' : '20px 48px 32px', borderTop: '1px solid #e8e8e8', background: '#fafafa' }}>
          <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#999', marginBottom: 8 }}>Terms & Conditions</div>
          <div style={{ fontSize: 12, color: '#888', lineHeight: 1.8 }}>
            {/* Follows the invoice's own rate, so the terms never contradict the totals above */}
            {Number(taxRate) > 0
              ? `All amounts in INR. Prices are exclusive of GST; GST at ${Number(taxRate)}% is added to the subtotal above.`
              : underNewProcess(invoice)
                ? 'All amounts are in INR and inclusive of GST.'
                : 'All amounts in INR. No GST has been charged on this invoice.'}
          </div>
          <div style={{ marginTop: 24, textAlign: 'center', fontSize: 13, color: '#aaa' }}>
            Thank you for your trust in Flent. 🏠
          </div>
        </div>

      </div>

      {/* Rate Card Modal */}
      {showRateCard && (
        <RateCardModal
          onAdd={addFromRateCard}
          onClose={() => setShowRateCard(false)}
        />
      )}
    </div>
  )
}
