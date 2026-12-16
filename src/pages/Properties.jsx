import { Fragment, useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { NO_INVOICE_REASONS } from '../components/property/MilestoneStrip'
import { realName } from '../utils/propertyName'
import { useAuth } from '../contexts/AuthContext'
import { usePullToRefresh } from '../hooks/usePullToRefresh'
import { useIsMobile } from '../hooks/useIsMobile'
import { PullToRefreshIndicator } from '../components/PullToRefreshIndicator'
import LogoSpinner from '../components/LogoSpinner'
import { ago } from '../components/home/JourneyPanels'
import HomeMark from '../components/HomeMark'
import ExploreLedger from '../components/explore/ExploreLedger'
import { useExploreLedger } from '../components/explore/useExploreLedger'
import Billboard from '../components/properties/Billboard'
import CreatePidModal from '../components/properties/CreatePidModal'
import { useBillboard } from '../components/properties/useBillboard'
import { useFlip } from '../components/properties/useFlip'
import { liveState, PIN_RANK, setupFrom, until, DAY, inr, isOpen } from '../utils/billboard'

function fmtDate(str) {
  if (!str) return '—'
  return new Date(str).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

// Returns a display name from either a plain name or an email address
function parseName(str) {
  if (!str) return null
  const s = str.trim()
  if (!s) return null
  return s.includes('@') ? s.split('@')[0] : s
}

// Sentinel for "this field is empty" in a facet filter. Not a real value, so
// it cannot collide with a type or inspector name someone actually entered.
const FACET_BLANK = '\u0000blank'

const STATUS_LABEL = {
  completed: 'Completed',
  draft: 'Draft',
  submitted: 'Submitted',
  estimate_generated: 'Estimate ready',
}

function titleCase(str) {
  return (str || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

function StatusBadge({ status }) {
  const map = {
    draft:              { color: 'var(--text-muted, #6b6d82)',  border: 'var(--border, #2e3040)',      label: 'draft' },
    submitted:          { color: '#60a5fa',                     border: 'rgba(96,165,250,0.3)',         label: 'submitted' },
    estimate_generated: { color: 'var(--green, #6f9a7e)',       border: 'rgba(111,154,126,0.3)',         label: 'estimate ready' },
  }
  const c = map[status] || { color: 'var(--text-muted, #6b6d82)', border: 'var(--border, #2e3040)', label: status || '—' }
  return (
    <span style={{
      fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 3,
      background: 'transparent', border: `1px solid ${c.border}`, color: c.color,
      fontFamily: 'var(--font-mono, monospace)', textTransform: 'lowercase', letterSpacing: '0.04em',
    }}>
      {c.label}
    </span>
  )
}

function DeleteModal({ pid, onConfirm, onCancel, deleting }) {
  return (
    <div style={m.overlay} onClick={onCancel}>
      <div style={m.sheet} onClick={e => e.stopPropagation()}>
        <div style={m.iconWrap}>
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
            <polyline points="3 6 5 6 21 6" stroke="#b0645b" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" stroke="#b0645b" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
            <path d="M10 11v6M14 11v6" stroke="#b0645b" strokeWidth="1.8" strokeLinecap="round"/>
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" stroke="#b0645b" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
        <div style={m.title}>Move PID{pid} to bin?</div>
        <div style={m.body}>
          All inspection data for <strong style={{ color: 'var(--text, #e8e8f0)' }}>PID{pid}</strong> will be moved to the bin. You can restore it later.
        </div>
        <div style={m.actions}>
          <button style={m.cancelBtn} onClick={onCancel} disabled={deleting}>Cancel</button>
          <button
            style={{ ...m.deleteBtn, opacity: deleting ? 0.6 : 1, cursor: deleting ? 'not-allowed' : 'pointer' }}
            onClick={onConfirm}
            disabled={deleting}
          >
            {deleting ? 'Moving…' : 'Move to bin'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ArchiveModal({ pid, onConfirm, onCancel, archiving }) {
  return (
    <div style={m.overlay} onClick={onCancel}>
      <div style={m.sheet} onClick={e => e.stopPropagation()}>
        <div style={{ ...m.iconWrap, background: 'rgba(200,150,62,0.12)' }}>
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
            <rect x="3" y="4" width="18" height="4" rx="1" stroke="var(--accent, #c8963e)" strokeWidth="1.8"/>
            <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" stroke="var(--accent, #c8963e)" strokeWidth="1.8" strokeLinecap="round"/>
            <path d="M10 12h4" stroke="var(--accent, #c8963e)" strokeWidth="1.8" strokeLinecap="round"/>
          </svg>
        </div>
        <div style={m.title}>Archive PID{pid}?</div>
        <div style={m.body}>
          <strong style={{ color: 'var(--text, #e8e8f0)' }}>PID{pid}</strong> moves to the archive and leaves this list.
          Nothing is deleted, and you can restore it at any time.
        </div>
        <div style={m.actions}>
          <button style={m.cancelBtn} onClick={onCancel} disabled={archiving}>Cancel</button>
          <button
            style={{ ...m.archiveBtn, opacity: archiving ? 0.6 : 1, cursor: archiving ? 'not-allowed' : 'pointer' }}
            onClick={onConfirm}
            disabled={archiving}
          >
            {archiving ? 'Archiving…' : 'Archive'}
          </button>
        </div>
      </div>
    </div>
  )
}

// A native select styled to match the app's .tct controls. Native because it
// is the one control that already works on a phone, with a keyboard and with
// a screen reader without being rebuilt.
function PropFilter({ label, value, onChange, options, allLabel, mobile }) {
  const on = value !== 'all'
  return (
    <label className={`tct tct-raised${on ? ' is-on' : ''}`} style={{ ...s.fsel, ...(mobile ? s.fselMobile : null) }}>
      <span style={{ ...s.fselLabel, color: on ? 'rgba(200,150,62,0.7)' : 'var(--text-muted, #6b6d82)' }}>{label}</span>
      <select value={value} onChange={e => onChange(e.target.value)} aria-label={label} style={s.fselSelect}>
        <option value="all">{allLabel}</option>
        {options.map(o => (
          <option key={o.key} value={o.key}>{o.label} ({o.n})</option>
        ))}
      </select>
      <span aria-hidden="true" style={s.fselCaret}>▾</span>
    </label>
  )
}

// The list as a table, the way a CRM shows an index: one row per property,
// every column sortable, the live stage beside the inspection facts, and the
// archive / bin actions at the end of the row where the cards had them.
const MONO_T = 'var(--font-mono, monospace)'
const URG_DOT = (u) => u === 'overdue' ? 'var(--red, #b0645b)' : (u === 'today' || u === 'soon') ? 'var(--amber, #c8963e)' : u === 'done' ? 'var(--green, #6f9a7e)' : 'var(--text-muted, #6b6d82)'
const PCOLS = [
  { key: 'pid',       label: 'PID',        val: r => String(r.pid) },
  { key: 'name',      label: 'Property',   val: r => (realName(r) || '').toLowerCase() },
  { key: 'type',      label: 'Type',       val: r => r.type || '' },
  { key: 'stage',     label: 'Stage',      val: (r, st) => st?.open_threads?.[0]?.stage_no ?? 99 },
  { key: 'age',       label: 'Waiting',    val: (r, st) => st ? st.age_days : -1 },
  { key: 'money',     label: 'Spent / appr.', val: (r, st, b) => b ? Number(b.spent || 0) : -1 },
  { key: 'inspected', label: 'Inspected',  val: r => r.inspection_date || '' },
  { key: 'owner',     label: 'Owner',      val: r => r.owner || '' },
  { key: 'status',    label: 'Inspection', val: r => r.status || '' },
  { key: 'created',   label: 'Created',    val: r => r.property_created_at || '' },
]
function PropTable({ rows, stageByPid, sort, setSort, onOpen, onArchive, onBin, boardByPid, now }) {
  const col = PCOLS.find(c => c.key === sort.key) || PCOLS.find(c => c.key === 'inspected')
  // Live setups, then inspections in progress, then setups starting within
  // 24 hours sit on top; everything else keeps the column sort below them.
  const sorted = [...rows].sort((a, b) => {
    const A = col.val(a, stageByPid.get(String(a.pid)), boardByPid.get(String(a.pid))), B = col.val(b, stageByPid.get(String(b.pid)), boardByPid.get(String(b.pid)))
    return (A < B ? -1 : A > B ? 1 : 0) * (sort.dir === 'asc' ? 1 : -1)
  }).map(r => ({ r, live: liveState(boardByPid.get(String(r.pid)), now) }))
    .sort((a, b) => PIN_RANK[a.live] - PIN_RANK[b.live])
  const anyPinned = sorted.some(x => x.live !== 'normal')
  const groupOf = (x) => PIN_GROUP[x.live] || 'Everything else'
  const bodyRef = useRef(null)
  useFlip(bodyRef, sorted.map(x => `${x.r.pid}:${x.live}`).join())
  const th = { textAlign: 'left', padding: '9px 12px', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', fontFamily: MONO_T, cursor: 'pointer', whiteSpace: 'nowrap', userSelect: 'none' }
  const td = { padding: '9px 12px', borderTop: '1px solid var(--border, #2e3040)', whiteSpace: 'nowrap' }
  const iconBtn = { width: 30, height: 30, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 7, border: '1px solid var(--border, #2e3040)', background: 'var(--bg-input, #252731)', color: 'var(--text-muted, #6b6d82)', cursor: 'pointer' }
  return (
    <div style={{ border: '1px solid var(--border, #2e3040)', borderRadius: 10, overflowX: 'auto', background: 'var(--bg-panel, #1e2028)' }}>
      <style>{`.p-row:hover { background: var(--bg-input, #252731); } .p-act:hover { border-color: var(--accent, #c8963e) !important; color: var(--accent, #c8963e) !important; } .p-bin:hover { border-color: rgba(176,100,91,0.5) !important; color: #b0645b !important; }`}</style>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ background: 'var(--bg-input, #252731)' }}>
            {PCOLS.map(c => (
              <th key={c.key} onClick={() => setSort(s => s.key === c.key ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: ['inspected', 'created', 'age', 'money'].includes(c.key) ? 'desc' : 'asc' })}
                aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                style={{ ...th, color: sort.key === c.key ? 'var(--accent, #c8963e)' : 'var(--text-muted, #6b6d82)' }}>
                {c.label}{sort.key === c.key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
              </th>
            ))}
            <th style={{ ...th, cursor: 'default', width: 80 }} />
          </tr>
        </thead>
        <tbody ref={bodyRef}>
          {sorted.map(({ r, live }, i) => {
            const st = stageByPid.get(String(r.pid))
            const b = boardByPid.get(String(r.pid))
            const group = groupOf(sorted[i])
            const divider = anyPinned && (i === 0 || group !== groupOf(sorted[i - 1]))
            return (
              <Fragment key={r.pid}>
              {divider && (
                <tr className="pl-divider"><td colSpan={PCOLS.length + 1}>
                  {group === 'Live now' && <span className="bb-dot" style={{ background: 'var(--green, #6f9a7e)', animation: 'bb-breathe 1.3s infinite' }} />}{group}
                </td></tr>
              )}
              <tr data-flip={r.pid} className={`p-row${live !== 'normal' ? ` pl-${live}` : ''}`} onClick={() => onOpen(r.pid)} style={{ cursor: 'pointer' }}>
                <td style={{ ...td, fontFamily: MONO_T, color: 'var(--accent, #c8963e)' }}>{live === 'soon' && <SetupRing b={b} now={now} />}{r.pid}</td>
                <td style={{ ...td, maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }} title={realName(r) || ''}>{realName(r) || <span style={{ color: 'var(--text-muted, #6b6d82)' }}>—</span>}</td>
                <td style={{ ...td, color: 'var(--text-dim, #9394a8)' }}>{r.type ? titleCase(r.type) : '—'}</td>
                <td style={{ ...td, color: 'var(--text-dim, #9394a8)' }}>
                  {live !== 'normal' && <LivePill live={live} b={b} now={now} />}
                  {st ? <>{live === 'normal' && <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: URG_DOT(st.urgency), marginRight: 7 }} />}{live === 'live' && b ? `${b.closed}/${b.items} items closed` : st.stage_label}</> : <span style={{ color: 'var(--text-muted, #6b6d82)' }}>{r.paused ? 'paused · clean slate' : '—'}</span>}
                  {r.invoice && (
                    <span title={`Final landlord invoice${r.invoice.issue_date ? ` dated ${fmtDate(r.invoice.issue_date)}` : ''} · ${r.invoice.status}`}
                      style={{ marginLeft: 8, padding: '1px 7px', borderRadius: 6, border: '1px solid rgba(111,154,126,0.5)', color: 'var(--green, #6f9a7e)', fontFamily: MONO_T, fontSize: 10.5, whiteSpace: 'nowrap' }}>invoiced</span>
                  )}
                  {!r.invoice && r.no_invoice_reason && (
                    <span title={`Closed without a landlord invoice — ${NO_INVOICE_REASONS[r.no_invoice_reason] || r.no_invoice_reason}`}
                      style={{ marginLeft: 8, padding: '1px 7px', borderRadius: 6, border: '1px solid rgba(200,150,62,0.45)', color: 'var(--accent, #c8963e)', fontFamily: MONO_T, fontSize: 10.5, whiteSpace: 'nowrap' }}>no invoice</span>
                  )}
                </td>
                <td style={{ ...td, fontFamily: MONO_T, fontSize: 11.5, color: st?.urgency === 'overdue' ? 'var(--red, #b0645b)' : 'var(--text-dim, #9394a8)' }}>{st ? `${ago(st.since, st.age_days)}${st.blocked_on && st.blocked_on !== 'setup_ops' ? ` · ${st.blocked_on}` : ''}` : '—'}</td>
                <td style={{ ...td, fontFamily: MONO_T, fontSize: 11.5, color: 'var(--text-dim, #9394a8)' }} title={b?.approved ? `${inr(b.spent)} paid out · ${inr(b.approved)} of approved estimate lines` : undefined}>
                  {b && (Number(b.spent) || Number(b.approved))
                    ? <><span style={Number(b.spent) > Number(b.approved || 0) && isOpen(b) ? { color: 'var(--red, #b0645b)', fontWeight: 700 } : undefined}>{inr(b.spent)}</span> / {b.approved ? inr(b.approved) : '—'}</>
                    : '—'}
                </td>
                <td style={{ ...td, fontFamily: MONO_T, fontSize: 11.5 }}>{fmtDate(r.inspection_date)}</td>
                <td style={{ ...td, color: 'var(--text-dim, #9394a8)' }} title={r.inspector && r.inspector !== r.owner ? `Inspected by ${r.inspector}` : undefined}>{r.owner || '—'}</td>
                <td style={td}><StatusBadge status={r.status} /></td>
                <td style={{ ...td, fontFamily: MONO_T, fontSize: 11.5, color: 'var(--text-muted, #6b6d82)' }}>{r.property_created_at ? fmtDate(r.property_created_at) : '—'}</td>
                <td style={{ ...td, textAlign: 'right' }} onClick={e => e.stopPropagation()}>
                  <span style={{ display: 'inline-flex', gap: 6 }}>
                    <button className="p-act" style={iconBtn} title="Archive" aria-label={`Archive PID ${r.pid}`} onClick={() => onArchive(r.pid)}>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="4" rx="1" stroke="currentColor" strokeWidth="2.2"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/><path d="M10 12h4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/></svg>
                    </button>
                    <button className="p-bin" style={iconBtn} title="Move to bin" aria-label={`Move PID ${r.pid} to bin`} onClick={() => onBin(r.pid)}>×</button>
                  </span>
                </td>
              </tr>
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const PIN_GROUP = { live: 'Live now', insp: 'Live now', soon: 'Setup in the next 24 hours' }
function SetupRing({ b, now }) {
  const f = b && setupFrom(b)
  if (!f) return null
  return <span className="pl-ring" style={{ '--p': Math.max(0, Math.min(1, (f - now) / DAY)).toFixed(3) }} title={`Setup ${until(f - now)}, 9:00`} />
}
function LivePill({ live, b, now }) {
  if (live === 'live') return <span className="pl-pill live"><i />LIVE · {b?.onsite || 0} ON SITE</span>
  if (live === 'insp') return <span className="pl-pill insp"><i />INSPECTING</span>
  if (live === 'soon') return <span className="pl-pill soon">SETUP {until(setupFrom(b) - now).toUpperCase()} · 9:00</span>
  return null
}

// A PID is a number. A property kept under a name ("Canterbury Apartment")
// was set up from an exploratory visit before it had one.
const hasPid = (pid) => /^\d+$/.test(String(pid ?? '').trim())

export default function Properties() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const isMobile = useIsMobile()

  // Three ways in. "With PID" and "No PID" filter the one property list — a
  // property kept under a name rather than a number is the second — and every
  // row still opens its property. "Exploratory" is Stage's visits that have no
  // property yet. Kept in the URL so a link or a back press lands on the same side.
  const [params, setParams] = useSearchParams()
  const view = ['none', 'explore'].includes(params.get('view')) ? params.get('view') : 'pid'
  const setView = (v) => setParams(p => { const n = new URLSearchParams(p); if (v === 'pid') n.delete('view'); else n.set('view', v); return n }, { replace: true })
  const explore = useExploreLedger(null, null)
  const exploreCount = explore.rows.filter(r => !r.pid).length

  // Where each property stands, from the journey engine — one read, keyed by PID.
  const [stageByPid, setStageByPid] = useState(() => new Map())
  useEffect(() => {
    supabase.rpc('property_journey_state', { p_scope: 'all' }).then(({ data, error }) => {
      if (!error) setStageByPid(new Map((data || []).map(r => [String(r.pid), r])))
    })
  }, [])
  const [sort, setSort] = useState({ key: 'inspected', dir: 'desc' })
  // The billboard's live read: setups, red flags, the journey and the week.
  const board = useBillboard()
  const boardByPid = useMemo(() => new Map(board.rows.map(r => [String(r.pid), r])), [board.rows])
  const [rows, setRows]             = useState([])
  const [loading, setLoading]       = useState(true)
  const [search, setSearch]         = useState('')
  const [confirmPid, setConfirmPid] = useState(null)
  const [creating, setCreating]     = useState(false)
  const [isStaff, setIsStaff]       = useState(false)
  useEffect(() => { supabase.rpc('pulse_is_staff').then(({ data }) => setIsStaff(data === true)) }, [])
  const [deleting, setDeleting]     = useState(false)
  const [binCount, setBinCount]     = useState(0)
  const [archiveCount, setArchiveCount] = useState(0)
  const [archivePid, setArchivePid] = useState(null)
  const [archiving, setArchiving]   = useState(false)
  const [archiveError, setArchiveError] = useState(null)
  const [monthF, setMonthF]         = useState('all')
  const [inspectorF, setInspectorF] = useState('all')
  const [typeF, setTypeF]           = useState('all')
  const [statusF, setStatusF]       = useState('all')

  const fetchData = useCallback(() => {
    Promise.all([
      supabase
        .from('properties')
        .select('pid, name, type, address, created_at, no_invoice_reason, journey_paused_at, assigned_to, owner_email')
        .is('deleted_at', null)
        .order('created_at', { ascending: false }),
      supabase
        .from('inspections')
        .select('pid, house_type, inspection_date, status, config, owner_email')
        .order('created_at', { ascending: false }),
      supabase.from('properties_bin').select('pid'),
      supabase
        .from('estimates')
        .select('pid, inspector_name, created_by')
        .order('created_at', { ascending: false }),
      supabase.from('properties_archive').select('pid'),
      // Invoiced = a final landlord invoice (sent / paid / overdue) with lines —
      // the same test the journey and the close check use. Drafts don't count.
      supabase.from('landlord_invoices').select('pid, status, issue_date, landlord_invoice_items(id)').in('status', ['sent', 'paid', 'overdue']),
    ]).then(([{ data: props }, { data: insp }, { data: binRows }, { data: ests }, archiveRes, invRes]) => {
      const invoiced = new Map()
      for (const v of invRes?.data || []) if ((v.landlord_invoice_items || []).length && v.pid) {
        const prev = invoiced.get(v.pid)
        if (!prev || (v.issue_date || '') > (prev.issue_date || '')) invoiced.set(v.pid, v)
      }
      const inspections = insp || []
      const properties  = props || []
      const estimates   = ests || []
      const deletedPids = new Set((binRows || []).map(r => r.pid))
      // A failed archive read must not silently un-hide every archived
      // property; say so instead, and leave the list alone.
      setArchiveError(archiveRes.error ? archiveRes.error.message : null)
      const archivedPids = new Set((archiveRes.data || []).map(r => r.pid))

      // Most recent estimate per PID → email fallback for legacy PIDs
      const estimateEmailMap = new Map()
      for (const e of estimates) {
        if (!estimateEmailMap.has(e.pid)) {
          const name = parseName(e.inspector_name) || parseName(e.created_by)
          if (name) estimateEmailMap.set(e.pid, name)
        }
      }

      const pidMap = new Map()
      // Build from inspections first — authoritative source for all PIDs
      // Also captures owner_email (populated going forward on all new inspections)
      for (const insp of inspections) {
        if (deletedPids.has(insp.pid) || archivedPids.has(insp.pid)) continue
        if (!pidMap.has(insp.pid)) {
          pidMap.set(insp.pid, {
            pid: insp.pid, type: insp.house_type,
            inspection_date: insp.inspection_date, status: insp.status,
            owner_email: insp.owner_email || null,
          })
        }
      }
      // Layer in properties metadata without dropping any PID
      for (const p of properties) {
        if (deletedPids.has(p.pid) || archivedPids.has(p.pid)) continue
        pidMap.set(p.pid, {
          ...(pidMap.get(p.pid) || { pid: p.pid }),
          name: p.name, address: p.address,
          type: (pidMap.get(p.pid)?.type) || p.type,
          property_created_at: p.created_at,
          no_invoice_reason: p.no_invoice_reason,
          invoice: invoiced.get(p.pid) || null,
          paused: !!p.journey_paused_at,
          // who owns it now (set from the ⋯ menu): assigned_to, else the property's owner
          prop_owner: (p.assigned_to || '').trim() || p.owner_email || null,
        })
      }
      // Inspector: inspection.owner_email → estimate created_by → null.
      // Owner: the property's owner, else the inspector (older PIDs have none).
      for (const [pid, data] of pidMap) {
        const inspector = parseName(data.owner_email) || estimateEmailMap.get(pid) || null
        const owner = parseName(data.prop_owner) || inspector
        pidMap.set(pid, { ...data, inspector, owner, invoice: data.invoice || invoiced.get(pid) || null })
      }

      const allProperties = [...pidMap.values()]
      console.log('PROPERTIES LIST COUNT:', allProperties.length)

      setRows(allProperties)
      setBinCount(binRows?.length || 0)
      setArchiveCount(archivedPids.size)
      setLoading(false)
    })
  }, [])

  const { pullDistance, isRefreshing } = usePullToRefresh(fetchData)

  useEffect(() => { fetchData() }, [fetchData])

  // Memoised so the facet tally below actually memoises — a fresh array on
  // every render made its useMemo recompute unconditionally.
  const allProps = useMemo(() => {
    const out = []
    const seen = new Set()
    for (const row of rows) {
      if (!row.pid || seen.has(row.pid)) continue
      seen.add(row.pid)
      out.push(row)
    }
    return out
  }, [rows])
  // The side of the toggle being looked at. Facets, counts and the empty state
  // all follow it, so "No PID" reads as a list of its own.
  const pidCount = useMemo(() => allProps.filter(r => hasPid(r.pid)).length, [allProps])
  const grouped = useMemo(() => allProps.filter(r => hasPid(r.pid) === (view !== 'none')), [allProps, view])

  // Facet options are built from the properties actually on the list, with
  // counts, so the dropdowns can never offer a month nobody inspected or omit
  // a building type somebody used. Blanks get their own option rather than
  // being dropped — an unassigned property is exactly the one you go looking
  // for, and skipping it made the counts fail to add up to the total.
  const facets = useMemo(() => {
    const tally = (pick, blankLabel, labelOf) => {
      const m = new Map()
      let blank = 0
      for (const r of grouped) {
        const raw = pick(r)
        if (raw == null || String(raw).trim() === '') { blank++; continue }
        const key = String(raw).trim().toLowerCase()
        if (!m.has(key)) m.set(key, { key, label: labelOf ? labelOf(raw) : String(raw).trim(), n: 0 })
        m.get(key).n++
      }
      const out = [...m.values()]
      if (blank) out.push({ key: FACET_BLANK, label: blankLabel, n: blank })
      return out
    }

    const months = tally(
      r => (r.inspection_date || '').slice(0, 7),
      'No inspection date',
      ym => {
        const [y, mo] = ym.split('-').map(Number)
        return new Date(y, mo - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
      },
    ).sort((a, b) => (a.key === FACET_BLANK ? 1 : b.key === FACET_BLANK ? -1 : b.key.localeCompare(a.key)))

    const alpha = (list) => list.sort((a, b) =>
      a.key === FACET_BLANK ? 1 : b.key === FACET_BLANK ? -1 : a.label.localeCompare(b.label))

    return {
      months,
      inspectors: alpha(tally(r => r.owner, 'Unassigned')),
      types:      alpha(tally(r => r.type, 'No type', titleCase)),
      statuses:   alpha(tally(r => r.status, 'No status', s => STATUS_LABEL[s] || s)),
    }
  }, [grouped])

  const matchesFacet = (val, sel) => {
    if (sel === 'all') return true
    const v = (val == null ? '' : String(val)).trim().toLowerCase()
    return sel === FACET_BLANK ? v === '' : v === sel
  }

  const needle = search.trim().toLowerCase()
  const filtered = grouped.filter(r => {
    if (!matchesFacet((r.inspection_date || '').slice(0, 7), monthF)) return false
    if (!matchesFacet(r.owner, inspectorF)) return false
    if (!matchesFacet(r.type, typeF))           return false
    if (!matchesFacet(r.status, statusF))       return false
    if (!needle) return true
    // Widened from PID-only: with filters above it, searching by the name or
    // address you actually remember is the common case.
    return [r.pid, r.name, r.address, r.type, r.owner, r.inspector]
      .some(f => (f || '').toLowerCase().includes(needle))
  })

  const activeFilters = [monthF, inspectorF, typeF, statusF].filter(v => v !== 'all').length

  // Phone cards pin the same way the table does: live, inspecting, setup within 24h.
  const mobileRows = filtered.map(row => ({ row, live: liveState(boardByPid.get(String(row.pid)), board.now) }))
    .sort((a, b) => PIN_RANK[a.live] - PIN_RANK[b.live])
  const mobileListRef = useRef(null)
  useFlip(mobileListRef, mobileRows.map(x => `${x.row.pid}:${x.live}`).join())
  function clearFilters() {
    setMonthF('all'); setInspectorF('all'); setTypeF('all'); setStatusF('all'); setSearch('')
  }

  // Archiving is the same shape as the soft delete, into a different bucket.
  // The properties update is best-effort on purpose: a PID can exist only in
  // inspections with no properties row, and the archive row is what actually
  // hides it, so an update touching zero rows is not a failure. A failed
  // archive insert is.
  async function handleArchive() {
    if (!archivePid) return
    setArchiving(true)
    const prop = rows.find(r => r.pid === archivePid)
    const archivedBy = user?.email || 'admin'

    await supabase.from('properties')
      .update({ archived_at: new Date().toISOString(), archived_by: archivedBy })
      .eq('pid', archivePid)

    const { error } = await supabase.from('properties_archive').insert({
      pid:           archivePid,
      name:          prop?.name || archivePid,
      type:          prop?.type,
      archived_by:   archivedBy,
      original_data: prop,
    })
    if (error) { setArchiveError(error.message); setArchiving(false); setArchivePid(null); return }

    setRows(prev => prev.filter(r => r.pid !== archivePid))
    setArchiveCount(c => c + 1)
    setArchiveError(null)
    setArchiving(false)
    setArchivePid(null)
  }

  async function handleSoftDelete() {
    if (!confirmPid) return
    setDeleting(true)
    const prop = rows.find(r => r.pid === confirmPid)
    const deletedBy = user?.email || 'admin'
    const { error } = await supabase
      .from('properties')
      .update({ deleted_at: new Date().toISOString(), deleted_by: deletedBy })
      .eq('pid', confirmPid)
    if (error) { alert('Delete failed: ' + error.message); setDeleting(false); return }
    // The two writes are not one transaction, and a bin row that never lands
    // leaves the worst of both: the property gone from the list, the PID still
    // held, and nothing in the bin to restore or erase. Put the property back
    // rather than leaving it in that state.
    const { error: binErr } = await supabase.from('properties_bin').insert({
      pid:           confirmPid,
      name:          prop?.name || confirmPid,
      type:          prop?.type,
      deleted_by:    deletedBy,
      original_data: prop,
    })
    if (binErr) {
      await supabase.from('properties').update({ deleted_at: null, deleted_by: null }).eq('pid', confirmPid)
      alert('Delete failed: ' + binErr.message)
      setDeleting(false)
      return
    }
    setRows(prev => prev.filter(r => r.pid !== confirmPid))
    setBinCount(c => c + 1)
    setDeleting(false)
    setConfirmPid(null)
  }

  return (
    <>
      <PullToRefreshIndicator pullDistance={pullDistance} isRefreshing={isRefreshing} />
      <div style={s.page}>


      {/* Page bar — what this is, how many, search, and the places a property goes when it leaves the list */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 24px', paddingTop: 'calc(env(safe-area-inset-top, 0px) + 10px)', background: 'var(--bg-panel, #1e2028)', borderBottom: '1px solid var(--border, #2e3040)', position: 'sticky', top: 0, zIndex: 100 }}>
        <HomeMark />
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 15, fontWeight: 600 }}>Properties</span>
          <div role="tablist" aria-label="Which properties" style={s.seg}>
            {[['pid', 'With PID', loading ? '…' : pidCount, 'Onboarded — has a PID number'],
              ['none', 'No PID', loading ? '…' : allProps.length - pidCount, 'In Pulse under a name, no PID number yet'],
              ['explore', 'Exploratory', explore.loading ? '…' : exploreCount, 'Visits from Stage with no property yet']].map(([k, l, n, hint]) => {
              const on = view === k
              return (
                <button key={k} type="button" role="tab" aria-selected={on} title={hint} onClick={() => setView(k)}
                  style={{ ...s.segBtn, ...(on ? s.segOn : null) }}>
                  {l}<span style={{ ...s.segCount, ...(on ? s.segCountOn : null) }}>{n}</span>
                </button>
              )
            })}
          </div>
        </div>
        {view !== 'explore' && <div style={{ position: 'relative', width: '100%', maxWidth: 360, flex: '1 1 220px' }}>
          <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted, #6b6d82)', pointerEvents: 'none', display: 'flex' }}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <circle cx="6" cy="6" r="4" stroke="currentColor" strokeWidth="1.4"/>
              <path d="M9.5 9.5l2 2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/>
            </svg>
          </span>
          <input
            type="text"
            placeholder="search pid, name, address, owner…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{ width: '100%', padding: '9px 32px 9px 34px', background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)', borderRadius: 100, color: 'var(--text, #e8e8f0)', fontSize: 13, fontFamily: 'var(--font-mono, monospace)', outline: 'none', boxSizing: 'border-box' }}
          />
          {search && (
            <button onClick={() => setSearch('')} style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', color: 'var(--text-muted, #6b6d82)', fontSize: 16, cursor: 'pointer', lineHeight: 1, padding: 0 }}>×</button>
          )}
        </div>}
        <div style={{ marginLeft: 'auto' }}>
          <div style={s.headerBtns}>
          <button
            style={s.binHeaderBtn}
            onClick={() => navigate('/properties/payments')}
            title="Payments across every property"
            aria-label="Payments across every property"
            onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--accent, #c8963e)'}
            onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--border, #2e3040)'}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
              <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            </svg>
          </button>

          <button
            style={s.binHeaderBtn}
            onClick={() => navigate('/properties/archive')}
            title="View archive"
            aria-label="View archive"
            onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--accent, #c8963e)'}
            onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--border, #2e3040)'}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
              <rect x="3" y="4" width="18" height="4" rx="1" stroke="currentColor" strokeWidth="2"/>
              <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              <path d="M10 12h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            </svg>
            {archiveCount > 0 && <span style={s.archiveBadge}>{archiveCount}</span>}
          </button>

          <button
            style={s.binHeaderBtn}
            onClick={() => navigate('/properties/bin')}
            title="View bin"
            aria-label="View bin"
            onMouseEnter={e => e.currentTarget.style.borderColor = 'rgba(176,100,91,0.5)'}
            onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--border, #2e3040)'}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
              <polyline points="3 6 5 6 21 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M10 11v6M14 11v6" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            {binCount > 0 && <span style={s.binBadge}>{binCount}</span>}
          </button>

          {/* a PID before its inspection — staff only, with a warning and a reason */}
          {isStaff && (
            <button
              style={{ ...s.binHeaderBtn, color: 'var(--accent, #c8963e)', borderColor: 'rgba(200,150,62,0.45)', background: 'rgba(200,150,62,0.10)' }}
              onClick={() => setCreating(true)}
              title="Create a PID without an inspection"
              aria-label="Create a PID without an inspection"
              onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--accent, #c8963e)'}
              onMouseLeave={e => e.currentTarget.style.borderColor = 'rgba(200,150,62,0.45)'}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"/>
              </svg>
            </button>
          )}
        </div>
        </div>
      </div>


      {archiveError && (
        <div style={s.errorStrip}>
          Archive unavailable — {archiveError}
          {/relation|does not exist|schema cache|Could not find the table/i.test(archiveError) && (
            <> · run <code style={{ color: 'var(--text-dim, #9394a8)' }}>supabase/migrations/property_archive.sql</code></>
          )}
        </div>
      )}

      {/* Grid */}
      <main style={s.main}>
        {view === 'explore' ? (
          <ExploreLedger listOnly unlinkedOnly allTime ledger={explore} setAllTime={() => {}} />
        ) : (<>
        {view === 'pid' && <Billboard data={board} onOpen={(pid) => navigate(`/properties/${pid}`)} />}
        {/* Filters. Options and counts come from the properties actually on the
            list, so a month nobody inspected is never offered. */}
        {!loading && grouped.length > 0 && (
          <div style={s.fbar}>
            <PropFilter label="Month"     value={monthF}     onChange={setMonthF}     options={facets.months} mobile={isMobile}     allLabel="All months" />
            <PropFilter label="Owner" value={inspectorF} onChange={setInspectorF} options={facets.inspectors} mobile={isMobile} allLabel="All owners" />
            <PropFilter label="Type"      value={typeF}      onChange={setTypeF}      options={facets.types} mobile={isMobile}      allLabel="All types" />
            <PropFilter label="Status"    value={statusF}    onChange={setStatusF}    options={facets.statuses} mobile={isMobile}   allLabel="Any status" />
            {(activeFilters > 0 || search) && (
              <button className="tct tct-bare" style={s.fclear} onClick={clearFilters}>
                Clear{activeFilters > 0 ? ` ${activeFilters} filter${activeFilters > 1 ? 's' : ''}` : ''}
              </button>
            )}
            <span style={s.fcount}>{filtered.length} of {grouped.length}</span>
          </div>
        )}
        {loading ? (
          <LogoSpinner />
        ) : filtered.length === 0 ? (
          <div style={s.emptyState}>
            <div style={s.emptyTitle}>{grouped.length === 0 ? (view === 'none' ? 'Every property has a PID' : 'No properties yet') : 'Nothing matches'}</div>
            {grouped.length > 0 && (
              <>
                <div style={s.emptySub}>
                  {search ? <>No property matches “{search.trim()}”{activeFilters > 0 ? ' with these filters' : ''}.</>
                          : 'No property matches these filters.'}
                </div>
                <button className="tct tct-raised" style={s.emptyClear} onClick={clearFilters}>Clear everything</button>
              </>
            )}
          </div>
        ) : !isMobile ? (
          <PropTable rows={filtered} stageByPid={stageByPid} sort={sort} setSort={setSort} boardByPid={boardByPid} now={board.now}
            onOpen={(pid) => navigate(`/properties/${pid}`)} onArchive={setArchivePid} onBin={setConfirmPid} />
        ) : (
          <div style={s.list} ref={mobileListRef}>
            {mobileRows.map(({ row, live }) => (
              <div key={row.pid} style={s.cardWrap} data-flip={row.pid}>
                {/* Archive — sits left of the delete ×, in the order you'd
                    reach for them: put it away first, throw it out second. */}
                <button
                  style={s.archiveBtn}
                  onClick={() => setArchivePid(row.pid)}
                  title="Archive"
                  aria-label={`Archive PID ${row.pid}`}
                  onMouseEnter={e => {
                    e.currentTarget.style.background = 'rgba(200,150,62,0.18)'
                    e.currentTarget.style.borderColor = 'var(--accent, #c8963e)'
                    e.currentTarget.style.color = 'var(--accent, #c8963e)'
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.background = 'var(--bg-input, #252731)'
                    e.currentTarget.style.borderColor = 'var(--border, #2e3040)'
                    e.currentTarget.style.color = 'var(--text-muted, #6b6d82)'
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none">
                    <rect x="3" y="4" width="18" height="4" rx="1" stroke="currentColor" strokeWidth="2.4"/>
                    <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"/>
                    <path d="M10 12h4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"/>
                  </svg>
                </button>

                {/* × delete button */}
                <button
                  style={s.closeBtn}
                  onClick={() => setConfirmPid(row.pid)}
                  title="Move to bin"
                  onMouseEnter={e => {
                    e.currentTarget.style.background = 'rgba(176,100,91,0.18)'
                    e.currentTarget.style.borderColor = 'rgba(176,100,91,0.5)'
                    e.currentTarget.style.color = '#b0645b'
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.background = 'var(--bg-input, #252731)'
                    e.currentTarget.style.borderColor = 'var(--border, #2e3040)'
                    e.currentTarget.style.color = 'var(--text-muted, #6b6d82)'
                  }}
                >
                  ×
                </button>

                <button
                  style={s.card}
                  className={live !== 'normal' ? `pl-card pl-${live}` : undefined}
                  onClick={() => navigate(`/properties/${row.pid}`)}
                  onMouseEnter={e => {
                    e.currentTarget.style.borderColor = 'var(--accent, #c8963e)'
                    e.currentTarget.style.boxShadow = '0 0 0 1px var(--accent, #c8963e)'
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.borderColor = 'var(--border-dash, #3a3d52)'
                    e.currentTarget.style.boxShadow = 'none'
                  }}
                >
                  <div style={s.cardTop}>
                    {live !== 'normal' && <div><LivePill live={live} b={boardByPid.get(String(row.pid))} now={board.now} /></div>}
                    <div style={s.pidText}>{live === 'soon' && <SetupRing b={boardByPid.get(String(row.pid))} now={board.now} />}PID {row.pid}</div>
                    {/* The name sits with the PID rather than replacing it:
                        staff say "two six six" to each other, and the estate
                        sheet says Saikrupa. One line each, and nothing at all
                        for a property whose name is still a placeholder. */}
                    {realName(row) && <div style={s.nameText} title={realName(row)}>{realName(row)}</div>}
                    {row.type && <span style={s.houseTypeBadge}>{titleCase(row.type)}</span>}
                    <div style={s.dateLine}>inspected: {fmtDate(row.inspection_date)}</div>
                    {row.property_created_at && <div style={s.dateLine}>created: {fmtDate(row.property_created_at)}</div>}
                    <div style={s.inspectorLine}>owner: {row.owner || '—'}{row.inspector && row.inspector !== row.owner ? ` · inspected by ${row.inspector}` : ''}</div>
                  </div>
                  <div style={s.cardBottom}>
                    <StatusBadge status={row.status} />
                    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" style={{ opacity: 0.3, flexShrink: 0 }}>
                      <path d="M5 2.5l4.5 4.5L5 11.5" stroke="var(--text, #e8e8f0)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                  </div>
                </button>
              </div>
            ))}
          </div>
        )}
        </>)}
      </main>

      {archivePid && (
        <ArchiveModal
          pid={archivePid}
          onConfirm={handleArchive}
          onCancel={() => !archiving && setArchivePid(null)}
          archiving={archiving}
        />
      )}

      {creating && <CreatePidModal onClose={() => setCreating(false)} onCreated={(pid) => { setCreating(false); navigate(`/properties/${pid}`) }} />}

      {confirmPid && (
        <DeleteModal
          pid={confirmPid}
          deleting={deleting}
          onConfirm={handleSoftDelete}
          onCancel={() => !deleting && setConfirmPid(null)}
        />
      )}
    </div>
    </>
  )
}

const s = {
  seg: { display: 'inline-flex', padding: 3, gap: 2, borderRadius: 10, background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)' },
  segBtn: { display: 'inline-flex', alignItems: 'center', gap: 7, minHeight: 32, padding: '0 12px', borderRadius: 8, border: 'none', background: 'transparent', color: 'var(--text-dim, #9394a8)', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' },
  segOn: { background: 'var(--bg-panel, #1e2028)', color: 'var(--text, #e8e8f0)', boxShadow: '0 1px 3px rgba(0,0,0,0.35)' },
  segCount: { fontSize: 11, fontFamily: 'var(--font-mono, monospace)', color: 'var(--text-muted, #6b6d82)' },
  segCountOn: { color: 'var(--accent, #c8963e)' },
  page: {
    minHeight: '100svh', background: 'var(--bg, #16171f)',
    display: 'flex', flexDirection: 'column',
    fontFamily: 'var(--font-sans, Poppins, sans-serif)', color: 'var(--text, #e8e8f0)',
  },
  header: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '0 20px', height: 56,
    background: 'var(--bg-panel, #1e2028)',
    borderBottom: '1px solid var(--border, #2e3040)',
    position: 'sticky', top: 0, zIndex: 10,
  },
  backBtn: {
    width: 36, height: 36,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)',
    borderRadius: 8, color: 'var(--text-dim, #9394a8)', cursor: 'pointer',
  },
  headerCenter: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 },
  headerTitle: { fontSize: 14, fontWeight: 600, color: 'var(--text, #e8e8f0)', fontFamily: 'var(--font-mono, monospace)' },
  headerSub: { fontSize: 10, color: 'var(--text-muted, #6b6d82)', fontFamily: 'var(--font-mono, monospace)' },
  binHeaderBtn: {
    position: 'relative',
    width: 36, height: 36,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)',
    borderRadius: 8, color: 'var(--text-muted, #6b6d82)', cursor: 'pointer',
    transition: 'border-color 0.15s',
  },
  binBadge: {
    position: 'absolute', top: -5, right: -5,
    minWidth: 16, height: 16, borderRadius: 8,
    background: '#b0645b', color: '#fff',
    fontSize: 9, fontWeight: 700, fontFamily: 'var(--font-mono, monospace)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: '0 4px',
    border: '2px solid var(--bg-panel, #1e2028)',
  },
  searchWrap: {
    padding: '12px 20px', background: 'var(--bg-panel, #1e2028)',
    borderBottom: '1px solid var(--border, #2e3040)',
  },
  searchInner: {
    display: 'flex', alignItems: 'center', gap: 10,
    background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)',
    borderRadius: 6, padding: '9px 12px',
  },
  searchInput: {
    flex: 1, background: 'transparent', border: 'none', outline: 'none',
    fontSize: 13, color: 'var(--text, #e8e8f0)', fontFamily: 'var(--font-mono, monospace)',
  },
  clearBtn: {
    background: 'transparent', border: 'none',
    color: 'var(--text-muted, #6b6d82)', fontSize: 16, cursor: 'pointer', lineHeight: 1, padding: 0,
  },
  main: { flex: 1, padding: '14px 24px 48px', width: '100%', boxSizing: 'border-box' },
  empty: {
    textAlign: 'center', padding: '60px 0',
    fontSize: 13, color: 'var(--text-muted, #6b6d82)', fontFamily: 'var(--font-mono, monospace)',
  },
  list: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10,
  },
  headerBtns: { display: 'flex', alignItems: 'center', gap: 8 },
  // Centred in the same 860px column as the tiles, sitting directly above
  // them rather than in the header strip — the panel background and border
  // are gone because it is now part of the content, not the chrome.
  fbar: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-start',
    gap: 8, marginBottom: 14,
  },
  fsel: {
    position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 7,
    height: 36, padding: '0 24px 0 12px', cursor: 'pointer', minWidth: 0,
  },
  fselLabel: {
    fontSize: 9, fontWeight: 500, letterSpacing: '0.085em', textTransform: 'uppercase',
    fontFamily: 'var(--font-mono, monospace)', flexShrink: 0,
  },
  fselSelect: {
    appearance: 'none', WebkitAppearance: 'none', background: 'none', border: 'none',
    outline: 'none', color: 'inherit', font: 'inherit', fontSize: 12,
    cursor: 'pointer', maxWidth: 160, minWidth: 0, flex: '1 1 auto', textOverflow: 'ellipsis',
  },
  fselCaret: {
    position: 'absolute', right: 10, fontSize: 8, opacity: 0.5, pointerEvents: 'none',
  },
  fselMobile: { height: 44, flex: '1 1 calc(50% - 4px)' },
  fclear: { height: 36, padding: '0 12px', fontSize: 12, display: 'inline-flex', alignItems: 'center', cursor: 'pointer' },
  fcount: {
    fontSize: 11, color: 'var(--text-muted, #6b6d82)',
    fontFamily: 'var(--font-mono, monospace)', whiteSpace: 'nowrap', marginLeft: 4,
  },
  emptyState: {
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    gap: 12, padding: '70px 20px', textAlign: 'center',
  },
  emptyTitle: { fontSize: 15, fontWeight: 600, color: 'var(--text-dim, #9394a8)', fontFamily: 'var(--font-mono, monospace)' },
  emptySub: { fontSize: 12.5, color: 'var(--text-muted, #6b6d82)', fontFamily: 'var(--font-mono, monospace)', lineHeight: 1.6 },
  emptyClear: { height: 38, padding: '0 16px', fontSize: 12.5, cursor: 'pointer', marginTop: 2 },
  archiveBadge: {
    position: 'absolute', top: -5, right: -5,
    minWidth: 16, height: 16, borderRadius: 8,
    background: 'var(--accent, #c8963e)', color: 'var(--on-accent, #1a1408)',
    fontSize: 9, fontWeight: 700, fontFamily: 'var(--font-mono, monospace)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: '0 4px',
    border: '2px solid var(--bg-panel, #1e2028)',
  },
  errorStrip: {
    padding: '11px 20px', background: 'rgba(176,100,91,0.10)',
    borderBottom: '1px solid rgba(176,100,91,0.35)',
    fontSize: 11.5, lineHeight: 1.6, color: '#b0645b',
    fontFamily: 'var(--font-mono, monospace)', textAlign: 'center',
  },
  cardWrap: { position: 'relative' },
  archiveBtn: {
    position: 'absolute', top: 8, right: 36, zIndex: 2,
    width: 22, height: 22, borderRadius: '50%',
    background: 'var(--bg-input, #252731)',
    border: '1px solid var(--border, #2e3040)',
    color: 'var(--text-muted, #6b6d82)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: 'pointer',
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
    padding: 0,
  },
  closeBtn: {
    position: 'absolute', top: 8, right: 8, zIndex: 2,
    width: 22, height: 22, borderRadius: '50%',
    background: 'var(--bg-input, #252731)',
    border: '1px solid var(--border, #2e3040)',
    color: 'var(--text-muted, #6b6d82)',
    fontSize: 14, lineHeight: 1,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: 'pointer',
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
    padding: 0,
  },
  card: {
    display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
    gap: 12, padding: '16px 16px 14px',
    background: 'var(--bg-panel, #1e2028)',
    border: '1px dashed var(--border-dash, #3a3d52)',
    borderRadius: 10,
    cursor: 'pointer', textAlign: 'left',
    transition: 'border-color 0.15s, box-shadow 0.15s',
    WebkitTapHighlightColor: 'transparent',
    width: '100%', fontFamily: 'inherit',
    color: 'var(--text, #e8e8f0)', minHeight: 110,
  },
  cardTop: { display: 'flex', flexDirection: 'column', gap: 3, paddingRight: 20 },
  cardBottom: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  pidText: {
    fontSize: 18, fontWeight: 700, color: 'var(--text, #e8e8f0)',
    fontFamily: 'var(--font-mono, monospace)', letterSpacing: '-0.3px',
  },
  // Sans, not mono: it is a name, and names of forty characters need the
  // narrower face and somewhere to be cut off.
  nameText: {
    fontSize: 12.5, fontWeight: 600, color: 'var(--text-dim, #9394a8)',
    lineHeight: 1.35, marginTop: -1, marginBottom: 1,
    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
  },
  houseTypeBadge: {
    alignSelf: 'flex-start', fontSize: 10, fontWeight: 600,
    padding: '2px 8px', borderRadius: 3,
    background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)',
    color: 'var(--text-dim, #9394a8)', textTransform: 'capitalize', fontFamily: 'var(--font-mono, monospace)',
  },
  dateLine: { fontSize: 11, color: 'var(--text-muted, #6b6d82)', fontFamily: 'var(--font-mono, monospace)' },
  inspectorLine: {
    fontSize: 11, color: 'var(--text-muted, #6b6d82)', fontFamily: 'var(--font-mono, monospace)',
    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
  },
}

const m = {
  overlay: {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)',
    backdropFilter: 'blur(4px)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 200, padding: '24px',
  },
  sheet: {
    width: '100%', maxWidth: 360,
    background: 'var(--bg-panel, #1e2028)', border: '1px solid var(--border, #2e3040)',
    borderRadius: 14, padding: '28px 24px 24px',
    boxShadow: '0 24px 64px rgba(0,0,0,0.5)',
    animation: 'fadeIn 0.15s ease',
  },
  iconWrap: {
    width: 52, height: 52, borderRadius: 12,
    background: 'rgba(176,100,91,0.10)', border: '1px solid rgba(176,100,91,0.25)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16,
  },
  title: {
    fontSize: 17, fontWeight: 700, color: 'var(--text, #e8e8f0)',
    fontFamily: 'var(--font-mono, monospace)', marginBottom: 8, letterSpacing: '-0.3px',
  },
  body: {
    fontSize: 13, lineHeight: 1.6, color: 'var(--text-muted, #6b6d82)',
    fontFamily: 'var(--font-mono, monospace)', marginBottom: 24,
  },
  actions: { display: 'flex', gap: 10 },
  archiveBtn: {
    flex: 1, padding: '11px 0', borderRadius: 8,
    background: 'rgba(200,150,62,0.15)', border: '1px solid rgba(200,150,62,0.45)',
    fontSize: 13, fontWeight: 600, color: 'var(--accent, #c8963e)',
    fontFamily: 'var(--font-mono, monospace)', transition: 'opacity 0.15s',
  },
  cancelBtn: {
    flex: 1, padding: '11px 0',
    background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)',
    borderRadius: 8, fontSize: 13, fontWeight: 600, color: 'var(--text-dim, #9394a8)',
    cursor: 'pointer', fontFamily: 'var(--font-mono, monospace)',
  },
  deleteBtn: {
    flex: 1, padding: '11px 0',
    background: 'rgba(176,100,91,0.15)', border: '1px solid rgba(176,100,91,0.4)',
    borderRadius: 8, fontSize: 13, fontWeight: 600, color: '#b0645b',
    cursor: 'pointer', fontFamily: 'var(--font-mono, monospace)', transition: 'opacity 0.15s',
  },
}
