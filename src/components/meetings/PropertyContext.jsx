import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { relTime } from '../alerts/useNotifications'
import { inr, dueInfo, STATUS } from '../../utils/meetings'
import { MONO } from './kit'

// Everything worth knowing about a PID while it is on the table:
// where it stands, who has it, the dates, the money, open work and what was
// decided about it before. One RPC — meeting_property_context().

const date = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—')

function Tile({ k, v, sub, tone }) {
  return (
    <div style={{ flex: '1 1 130px', minWidth: 0, padding: '10px 12px', borderRadius: 10, background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)' }}>
      <div style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted, #6b6d82)' }}>{k}</div>
      <div style={{ fontSize: 15, fontWeight: 600, marginTop: 4, color: tone || 'var(--text, #e8e8f0)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v}</div>
      {sub && <div style={{ fontSize: 11.5, color: 'var(--text-dim, #9394a8)', marginTop: 2, lineHeight: 1.4 }}>{sub}</div>}
    </div>
  )
}

export default function PropertyContext({ pid, onOpenTask, refreshKey }) {
  const [st, setSt] = useState({ pid: null, data: null, err: null })
  useEffect(() => {
    let alive = true
    supabase.rpc('meeting_property_context', { p_pid: pid }).then(({ data, error }) => {
      if (alive) setSt({ pid, data: data || null, err: error?.message || null })
    })
    return () => { alive = false }
  }, [pid, refreshKey])
  const c = st.pid === pid ? st.data : null
  const err = st.pid === pid ? st.err : null

  const head = (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
      <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-muted, #6b6d82)' }}>PROPERTY CONTEXT</span>
      <Link to={`/properties/${pid}`} style={{ fontFamily: MONO, fontSize: 11.5, color: 'var(--accent, #c8963e)', marginLeft: 'auto' }}>Open PID {pid} ›</Link>
    </div>
  )
  if (err) return <div>{head}<div style={{ fontSize: 12.5, color: 'var(--red, #b0645b)', marginTop: 8 }}>Couldn't load the property — {err}</div></div>
  if (!c) return <div>{head}<div style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)', marginTop: 8 }}>Loading…</div></div>
  if (!c.found) {
    return (
      <div>{head}
        <div style={{ fontSize: 13, color: 'var(--text-dim, #9394a8)', marginTop: 8, lineHeight: 1.5 }}>
          PID {pid} is not in Pulse yet{c.sheet?.property_name ? ` — the Holy Grail has it as ${c.sheet.property_name}${c.sheet.landlord_name ? ` (${c.sheet.landlord_name})` : ''}.` : '.'}
        </div>
      </div>
    )
  }

  const est = c.estimate
  const spend = c.spend || {}
  const estTotal = est ? Number(est.sent_total || est.total || 0) : 0
  const over = estTotal > 0 && Number(spend.total) > estTotal
  const wo = c.work_orders || {}
  const urgent = c.urgency === 'overdue'
  const kinds = Object.entries(spend.by_kind || {}).sort((a, b) => b[1] - a[1]).slice(0, 3)

  return (
    <div>
      {head}
      <div style={{ fontSize: 15, fontWeight: 600, marginTop: 6 }}>{c.name || `PID ${pid}`}</div>
      <div style={{ fontSize: 12.5, color: 'var(--text-dim, #9394a8)', marginTop: 2, lineHeight: 1.5 }}>
        Owner {c.owner_name || '—'}{c.assignee_name ? ` · assigned to ${c.assignee_name}` : ''}{c.landlord ? ` · landlord ${c.landlord}` : ''} · in Pulse {c.age_days}d
      </div>
      {(c.paused || c.no_inspection_reason) && (
        <div style={{ fontSize: 12.5, color: 'var(--accent, #c8963e)', marginTop: 6 }}>
          {c.paused ? 'Journey paused. ' : ''}{c.no_inspection_reason ? `Created without an inspection: “${c.no_inspection_reason}”` : ''}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
        <Tile k="Stage" v={c.closed_at ? 'Closed' : c.stage || '—'} tone={urgent ? 'var(--red, #b0645b)' : undefined}
          sub={[c.stage_age_days != null && !c.closed_at ? `${c.stage_age_days}d here` : null, c.blocked_on ? `waiting on ${String(c.blocked_on).replace(/_/g, ' ')}` : null].filter(Boolean).join(' · ') || null} />
        <Tile k="Next" v={c.next_action || '—'} sub={urgent ? 'overdue' : null} tone={urgent ? 'var(--red, #b0645b)' : undefined} />
        <Tile k="Setup" v={date(c.setup_date)} sub={c.milestones?.setup_closed ? 'closed' : c.days_to_setup != null ? (c.days_to_setup >= 0 ? `in ${c.days_to_setup}d` : `${-c.days_to_setup}d ago`) : null} />
        <Tile k="Handover" v={date(c.handover_date)} sub={c.milestones?.handover_done ? 'done' : null} />
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        <Tile k="Estimate" v={est ? inr(estTotal) : '—'} sub={est ? `${est.status}${est.approved_at ? ' · approved' : est.sent_at ? ` · sent ${relTime(est.sent_at)}` : ''}` : 'none yet'} />
        <Tile k="Spent" v={inr(spend.total)} tone={over ? 'var(--red, #b0645b)' : undefined}
          sub={spend.count ? `${spend.count} payment${spend.count === 1 ? '' : 's'}${over ? ` · ${inr(spend.total - estTotal)} over the estimate` : estTotal ? ` · ${Math.round((spend.total / estTotal) * 100)}% of estimate` : ''}` : 'nothing logged'} />
        <Tile k="Work orders" v={wo.total ? `${wo.open} open of ${wo.total}` : '—'}
          sub={[wo.vendor_done ? `${wo.vendor_done} to verify` : null, wo.next_start ? `next ${date(wo.next_start)}` : null].filter(Boolean).join(' · ') || null} />
        <Tile k="Utilities" v={c.utilities || '—'} sub={c.utilities ? 'on record' : 'none on record'} />
      </div>
      {kinds.length > 0 && (
        <div style={{ fontFamily: MONO, fontSize: 11, color: 'var(--text-muted, #6b6d82)', marginTop: 8 }}>
          Spend: {kinds.map(([k, v]) => `${k} ${inr(v)}`).join(' · ')}
        </div>
      )}

      {c.tasks.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontFamily: MONO, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--text-muted, #6b6d82)' }}>OPEN TASKS ON THIS PROPERTY</div>
          {c.tasks.map(t => {
            const due = dueInfo(t)
            return (
              <button key={t.id} type="button" onClick={() => onOpenTask?.(t.id)}
                style={{ display: 'flex', gap: 8, width: '100%', textAlign: 'left', padding: '7px 0', background: 'none', border: 'none', borderBottom: '1px solid var(--border, #2e3040)', color: 'var(--text, #e8e8f0)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>
                <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>{t.title}</span>
                <span style={{ fontFamily: MONO, fontSize: 11, color: t.status === 'blocked' ? 'var(--red, #b0645b)' : due?.tone || 'var(--text-dim, #9394a8)', whiteSpace: 'nowrap' }}>
                  {t.assignee_name} · {t.status === 'blocked' ? 'blocked' : due?.text || STATUS[t.status].label.toLowerCase()}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {c.decisions.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontFamily: MONO, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--text-muted, #6b6d82)' }}>DECIDED BEFORE</div>
          {c.decisions.map((d, i) => (
            <div key={i} style={{ padding: '7px 0', borderBottom: '1px solid var(--border, #2e3040)', fontSize: 13, lineHeight: 1.45 }}>
              {d.body}
              <span style={{ fontFamily: MONO, fontSize: 10.5, color: 'var(--text-muted, #6b6d82)', marginLeft: 8 }}>{d.meeting} · {relTime(d.created_at)}</span>
            </div>
          ))}
        </div>
      )}

      {c.recent?.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--text-dim, #9394a8)', marginTop: 12, lineHeight: 1.6 }}>
          <span style={{ fontFamily: MONO, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--text-muted, #6b6d82)' }}>LATELY </span>
          {c.recent.map(r => `${r.label} (${r.by_name || 'auto'}, ${relTime(r.changed_at)})`).join(' · ')}
        </div>
      )}
    </div>
  )
}
