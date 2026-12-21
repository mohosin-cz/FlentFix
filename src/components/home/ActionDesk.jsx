import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { DraftMessageButton } from '../comms/DraftMessage'
import { WAITING } from '../../utils/teamLoad'

// What needs you — the top of every desk.
//
// One list, built from every place Pulse hears about work, sorted so the
// thing to do first is on top. Three kinds of line:
//   To do      — a step on your property that waits on you; a landlord's
//                question nobody has answered; a vendor request to decide.
//   To chase   — a step on your property that waits on someone else (supply,
//                the landlord, a vendor). It is still your property, so it is
//                yours to push — these used to be invisible on the desk.
//   To inspect — PIDs supply added to the Holy Grail whose keys are in (or
//                nearly) and that nobody has inspected. Nobody owns them yet.
// Every line says why it is here and has the button that does the next thing.

const FONT = "var(--font-nav, 'Urbanist', 'Poppins', sans-serif)"
const C = {
  panel: 'var(--bg-panel, #1e2028)', input: 'var(--bg-input, #252731)', border: 'var(--border, #2e3040)',
  text: 'var(--text, #e8e8f0)', dim: 'var(--text-dim, #9394a8)', muted: 'var(--text-muted, #6b6d82)',
  accent: 'var(--accent, #c8963e)', green: 'var(--green, #6f9a7e)', red: 'var(--red, #b0645b)',
}
const SOFT = { red: 'rgba(176,100,91,0.12)', amber: 'rgba(200,150,62,0.12)', grey: 'var(--bg-input, #252731)' }
const RANK = { overdue: 0, today: 1, soon: 2, waiting: 3 }
const SHOW = 8

const CSS = `
.ad-head{display:flex;align-items:center;gap:8px 10px;padding:11px 14px;border-bottom:1px solid var(--border,#2e3040);flex-wrap:wrap}
.ad-chips{display:flex;gap:6px;flex-wrap:wrap;padding:10px 14px 0}
.ad-chip{min-height:30px;padding:0 10px;border-radius:999px;border:1px solid var(--border,#2e3040);background:transparent;color:var(--text-dim,#9394a8);font-family:${FONT};font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
.ad-chip[aria-pressed=true]{background:rgba(200,150,62,0.12);border-color:rgba(200,150,62,0.45);color:var(--accent,#c8963e);font-weight:700}
.ad-q{margin-left:auto;width:170px;height:30px;padding:0 9px;border-radius:8px;border:1px solid var(--border,#2e3040);background:var(--bg-input,#252731);color:var(--text,#e8e8f0);font-size:12.5px;font-family:inherit;outline:none}
.ad-rows{margin-top:10px;border-top:1px solid var(--border,#2e3040)}
.ad-rows>*+*{border-top:1px solid var(--border,#2e3040)}
.ad-row{display:flex;gap:8px 10px;align-items:center;padding:10px 14px;flex-wrap:wrap}
.ad-main{flex:1 1 240px;min-width:0}
.ad-acts{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.ad-btn{min-height:34px;padding:0 12px;border-radius:8px;border:1px solid rgba(200,150,62,0.45);background:rgba(200,150,62,0.12);color:var(--accent,#c8963e);font-family:${FONT};font-size:12px;font-weight:700;white-space:nowrap;cursor:pointer}
.ad-more{display:block;width:100%;padding:10px 14px;border:none;border-top:1px solid var(--border,#2e3040);background:transparent;color:var(--accent,#c8963e);font-family:${FONT};font-size:12px;font-weight:700;cursor:pointer;text-align:left}
@media (max-width:720px){
  .ad-q{margin-left:0;width:100%;height:38px;font-size:16px}
  .ad-chip{min-height:36px}
  .ad-btn{min-height:40px}
  .ad-acts{width:100%}
}`

const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const dayGap = (iso) => Math.round((new Date(iso + 'T00:00:00+05:30') - new Date(todayIso() + 'T00:00:00+05:30')) / 864e5)
const daysSince = (at) => Math.max(0, Math.floor((Date.now() - new Date(at).getTime()) / 864e5))
const relDay = (iso) => { const n = dayGap(iso); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago` }
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`
const cleanName = (name, pid) => (name || '').replace(new RegExp(`^${String(pid).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[·:-]?\\s*`), '') || name || String(pid)
// "United Ashton, 3BHK- II" and "- III" are one building
const building = (name) => (name || '').replace(/\s*-\s*[IVXL]+\s*$/i, '').trim()

// ── the extra reads: what the journey engine does not carry ────────────────
function useExtras(d, viewing) {
  const [x, setX] = useState({ loading: true, questions: [], inspect: [], approvals: [] })
  const estKey = (d?.estimates || []).map(e => e.id).join(',')
  const me = d?.me || ''
  const lookerIsAdmin = !!d?.is_admin && !viewing

  useEffect(() => {
    if (!me) return
    let on = true
    ;(async () => {
    const estIds = estKey ? estKey.split(',') : []
    const today = todayIso()
    const [dis, sheet, appr] = await Promise.all([
      estIds.length
        ? supabase.from('estimate_disputes').select('estimate_id, estimate_item_id, author_type, created_at').in('estimate_id', estIds).order('created_at', { ascending: true }).limit(5000)
        : Promise.resolve({ data: [] }),
      // keys in, or due within a week, and rent has not started
      supabase.from('sheet_properties').select('pid, property_name, units, key_handover_date, rent_start_date')
        .not('key_handover_date', 'is', null).gte('rent_start_date', today).limit(500),
      supabase.rpc('leave_approvers'),
    ])

    // questions: an item's thread whose latest message is the landlord's
    const last = new Map()
    for (const m of dis.data || []) last.set(`${m.estimate_id}:${m.estimate_item_id || m.created_at}`, m)
    const byEst = new Map()
    for (const m of last.values()) {
      if (m.author_type !== 'landlord') continue
      const g = byEst.get(m.estimate_id) || { n: 0, oldest: m.created_at }
      g.n += 1; if (m.created_at < g.oldest) g.oldest = m.created_at
      byEst.set(m.estimate_id, g)
    }
    const questions = [...byEst.entries()].map(([id, g]) => ({ id, ...g }))

    // to inspect: sheet PIDs with keys in (or within 7 days) that have no inspection at all
    const due = (sheet.data || []).filter(r => dayGap(r.key_handover_date) <= 7)
    let inspect = []
    if (due.length) {
      const pids = due.map(r => String(r.pid))
      const [ins, props] = await Promise.all([
        supabase.from('inspections').select('pid').in('pid', pids),
        supabase.from('properties').select('pid, owner_email, assigned_to, closed_at, archived_at, journey_paused_at, no_inspection_at, deleted_at').in('pid', pids),
      ])
      const inspected = new Set((ins.data || []).map(i => String(i.pid)))
      const prop = new Map((props.data || []).filter(p => !p.deleted_at).map(p => [String(p.pid), p]))
      const open = due.filter(r => {
        const pid = String(r.pid), p = prop.get(pid)
        if (inspected.has(pid)) return false
        // a property someone already owns shows up on their own desk through the journey
        if (p && (p.owner_email || p.assigned_to || p.closed_at || p.archived_at || p.journey_paused_at || p.no_inspection_at)) return false
        return true
      })
      const groups = new Map()
      for (const r of open) {
        const k = `${building(r.property_name)}|${r.key_handover_date}`
        const g = groups.get(k) || { key: k, name: building(r.property_name), keys: r.key_handover_date, rent: r.rent_start_date, pids: [] }
        g.pids.push(String(r.pid)); if (r.rent_start_date < g.rent) g.rent = r.rent_start_date
        groups.set(k, g)
      }
      inspect = [...groups.values()].map(g => ({ ...g, pids: g.pids.sort((a, b) => Number(a) - Number(b)) }))
    }

    // vendor requests: only for the people who decide them
    let approvals = []
    const approver = lookerIsAdmin || (appr.data || []).map(e => e.toLowerCase()).includes(me)
    if (approver) {
      const count = (t, statuses) => supabase.from(t).select('id', { count: 'exact', head: true }).in('status', statuses)
      const [lv, ex, ed, as] = await Promise.all([
        count('vendor_leaves', ['pending']), count('vendor_expenses', ['submitted']),
        count('vendor_edit_requests', ['requested', 'submitted']), count('vendor_asset_requests', ['requested']),
      ])
      approvals = [
        { key: 'leave', n: lv.count || 0, title: (n) => `Decide ${plural(n, 'leave request')}`, sub: 'vendors are waiting for a yes or no', route: '/vendors?tab=leave', go: 'Open leave' },
        { key: 'expense', n: ex.count || 0, title: (n) => `Review ${plural(n, 'expense claim')}`, sub: 'vendors have sent bills to be paid back', route: '/vendors?tab=expenses', go: 'Open claims' },
        { key: 'edit', n: ed.count || 0, title: (n) => `Answer ${plural(n, 'profile edit request')}`, sub: 'a vendor asked to change their details', route: '/vendors', go: 'Open vendors' },
        { key: 'asset', n: as.count || 0, title: (n) => `Decide ${plural(n, 'tool or asset request')}`, sub: 'vendors asked for equipment', route: '/vendors?tab=assets', go: 'Open requests' },
      ].filter(a => a.n > 0)
    }
    if (on) setX({ loading: false, questions, inspect, approvals })
    })()
    return () => { on = false }
  }, [me, estKey, lookerIsAdmin])
  return x
}

// ── turn everything into one list of lines ─────────────────────────────────
function buildLines({ rows, d, extras, replyDays }) {
  const out = []
  const nameOf = new Map()
  for (const r of rows) {
    nameOf.set(r.pid, r.property_name)
    const threads = (r.open_threads && r.open_threads.length) ? r.open_threads
      : [{ code: r.stage_code, label: r.stage_label, blocked_on: r.blocked_on, urgency: r.urgency, since: r.since, age_days: r.age_days, next_action_label: r.next_action_label, next_action_route: r.next_action_route }]
    for (const t of threads) {
      if (t.urgency === 'done' || !t.blocked_on || t.blocked_on === 'none') continue
      const mineToDo = t.blocked_on === 'setup_ops'
      const place = r.is_prospect ? r.property_name : cleanName(r.property_name, r.pid)
      const age = t.age_days ?? r.age_days
      // "Open" says nothing; the step's own name does
      const act = (!t.next_action_label || /^open$/i.test(t.next_action_label)) ? (t.label || 'Open') : t.next_action_label
      let why
      if (t.urgency === 'overdue') why = t.overdue_by ? `${plural(t.overdue_by, 'day')} over the limit` : 'overdue'
      else if (mineToDo && r.days_to_setup != null && r.days_to_setup >= 0) why = r.days_to_setup === 0 ? 'setup is today' : `setup in ${plural(r.days_to_setup, 'day')}`
      else why = age == null ? '' : age === 0 ? 'since today' : `for ${plural(age, 'day')}`
      out.push({
        id: `${r.pid}:${t.code}`, lane: mineToDo ? 'do' : 'chase', urgency: t.urgency || 'waiting', age: age || 0,
        pid: r.is_prospect ? null : r.pid, tag: r.is_prospect ? 'Explore' : null,
        title: act.replace(/^Explore · /, ''),
        sub: [place, t.label && t.label !== act ? t.label : null, mineToDo ? null : `waiting on ${(WAITING[t.blocked_on] || t.blocked_on).toLowerCase()}`].filter(Boolean).join(' · '),
        why, route: t.next_action_route || r.next_action_route, go: mineToDo ? 'Do it' : 'Open',
        draft: r.is_prospect ? null : { pid: r.pid, code: t.code },
        search: `${r.pid} ${r.property_name} ${t.label} ${t.next_action_label}`,
      })
    }
  }

  // a landlord's question with no reply — the engine's headline step can hide these
  const estById = new Map((d.estimates || []).map(e => [e.id, e]))
  for (const q of extras.questions) {
    const e = estById.get(q.id); if (!e) continue
    const waited = daysSince(q.oldest)
    out.push({
      id: `q:${q.id}`, lane: 'do', urgency: waited >= replyDays ? 'overdue' : 'today', age: waited, pid: e.pid,
      title: `Reply to ${plural(q.n, 'landlord question')}`,
      sub: `${cleanName(e.name, e.pid)} · ${e.approved || 0} of ${e.lines || 0} lines approved so far`,
      why: waited === 0 ? 'asked today' : `oldest asked ${plural(waited, 'day')} ago`,
      route: `/estimate/${q.id}`, go: 'Reply', search: `${e.pid} ${e.name} landlord question reply estimate`,
    })
  }

  for (const a of extras.approvals) {
    out.push({ id: `a:${a.key}`, lane: 'do', urgency: 'today', age: 0, tag: 'Vendors', title: a.title(a.n), sub: a.sub, why: 'waiting on you', route: a.route, go: a.go, search: `vendor ${a.key} ${a.sub}` })
  }

  for (const g of extras.inspect) {
    const k = dayGap(g.keys), rent = dayGap(g.rent)
    out.push({
      id: `i:${g.key}`, lane: 'inspect', urgency: k < 0 ? 'overdue' : k === 0 ? 'today' : 'soon', age: Math.max(0, -k),
      pid: g.pids.length === 1 ? g.pids[0] : null, tag: g.pids.length > 1 ? plural(g.pids.length, 'unit') : null,
      title: `Inspect ${g.name}`,
      sub: `${g.pids.length > 1 ? `PID ${g.pids.join(', ')}` : 'not inspected'} · nobody has ${g.pids.length > 1 ? 'these' : 'it'} yet · rent starts ${relDay(g.rent)}`,
      why: k < 0 ? `keys came in ${relDay(g.keys)}` : k === 0 ? 'keys come in today' : `keys come in ${relDay(g.keys)}`,
      route: `/inspections/new?pid=${encodeURIComponent(g.pids[0])}`, go: g.pids.length > 1 ? `Start with ${g.pids[0]}` : 'Start inspection',
      rentDays: rent, search: `${g.pids.join(' ')} ${g.name} inspect inspection keys`,
    })
  }

  return out.sort((a, b) => (RANK[a.urgency] - RANK[b.urgency]) || ((a.lane === 'do' ? 0 : a.lane === 'inspect' ? 1 : 2) - (b.lane === 'do' ? 0 : b.lane === 'inspect' ? 1 : 2)) || (b.age - a.age))
}

const LANES = [['all', 'All'], ['do', 'To do'], ['chase', 'To chase'], ['inspect', 'To inspect']]
const LANE_TAG = { do: ['To do', C.accent, SOFT.amber], chase: ['Chase', C.dim, SOFT.grey], inspect: ['Inspect', C.green, 'rgba(111,154,126,0.12)'] }

export default function ActionDesk({ rows, d, viewing, thresholds }) {
  const navigate = useNavigate()
  const extras = useExtras(d, viewing)
  const [lane, setLane] = useState('all')
  const [q, setQ] = useState('')
  const [all, setAll] = useState(false)
  const replyDays = Number(thresholds?.query_reply_days) || 1

  const lines = useMemo(() => buildLines({ rows, d, extras, replyDays }), [rows, d, extras, replyDays])
  const counts = useMemo(() => ({ all: lines.length, do: lines.filter(l => l.lane === 'do').length, chase: lines.filter(l => l.lane === 'chase').length, inspect: lines.filter(l => l.lane === 'inspect').length }), [lines])
  const late = lines.filter(l => l.urgency === 'overdue').length
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return lines.filter(l => (lane === 'all' || l.lane === lane) && (!s || l.search.toLowerCase().includes(s) || l.title.toLowerCase().includes(s)))
  }, [lines, lane, q])
  const list = all ? shown : shown.slice(0, SHOW)
  const whose = viewing ? 'them' : 'you'

  return (
    <section style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, minWidth: 0, fontFamily: FONT }}>
      <style>{CSS}</style>
      <div className="ad-head">
        <h2 style={{ margin: 0, fontSize: 13.5, color: C.text, fontWeight: 600 }}>{viewing ? 'What needs them' : 'What needs you'}</h2>
        <span style={{ fontSize: 11, color: C.muted }}>
          {extras.loading ? 'checking every source…' : lines.length === 0 ? 'nothing open' : `${lines.length} open${late ? ` · ${late} late` : ''} · most urgent first`}
        </span>
      </div>

      {lines.length > 0 && (
        <div className="ad-chips">
          {LANES.filter(([k]) => k === 'all' || counts[k] > 0).map(([k, l]) => (
            <button key={k} type="button" className="ad-chip" aria-pressed={lane === k} onClick={() => { setLane(k); setAll(false) }}>{l} {counts[k]}</button>
          ))}
          {lines.length > 5 && <input className="ad-q" value={q} onChange={e => setQ(e.target.value)} placeholder="Search PID or property" aria-label="Search what needs you" />}
        </div>
      )}

      {lines.length === 0 ? (
        <div style={{ padding: '12px 14px', fontSize: 12.5, color: C.muted }}>
          {extras.loading ? 'Loading…' : `Nothing is waiting on ${whose} and nothing needs a push. New work shows up here the moment a property moves, a landlord writes, or supply adds a PID.`}
        </div>
      ) : shown.length === 0 ? (
        <div style={{ padding: '12px 14px', fontSize: 12.5, color: C.muted, marginTop: 10, borderTop: `1px solid ${C.border}` }}>Nothing matches “{q}”.</div>
      ) : (
        <div className="ad-rows">
          {list.map(l => {
            const [tagText, tagColor, tagBg] = LANE_TAG[l.lane]
            const tone = l.urgency === 'overdue' ? [C.red, SOFT.red] : l.urgency === 'today' ? [C.accent, SOFT.amber] : [C.dim, SOFT.grey]
            return (
              <div key={l.id} className="ad-row">
                <div className="ad-main">
                  <div style={{ fontWeight: 600, fontSize: 13.5, overflowWrap: 'anywhere' }}>
                    <span style={{ display: 'inline-block', padding: '1px 7px', marginRight: 7, borderRadius: 6, fontSize: 10.5, fontWeight: 700, color: tagColor, background: tagBg, verticalAlign: '1px' }}>{tagText}</span>
                    {l.pid && <span style={{ fontSize: 11.5, color: C.accent, marginRight: 6 }}>{l.pid}</span>}
                    {l.title}
                    {l.tag && <span style={{ fontSize: 11.5, color: C.muted, fontWeight: 500 }}> · {l.tag}</span>}
                  </div>
                  <div style={{ fontSize: 11.5, color: C.muted, marginTop: 2, overflowWrap: 'anywhere' }}>{l.sub}</div>
                </div>
                <div className="ad-acts">
                  {l.why && <span style={{ display: 'inline-flex', alignItems: 'center', padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', color: tone[0], background: tone[1] }}>{l.why}</span>}
                  {l.lane === 'chase' && l.draft && <DraftMessageButton pid={l.draft.pid} code={l.draft.code} label="Nudge" compact />}
                  {l.route && <button type="button" className="ad-btn" onClick={() => navigate(l.route)}>{l.go} ›</button>}
                </div>
              </div>
            )
          })}
          {shown.length > SHOW && <button type="button" className="ad-more" onClick={() => setAll(a => !a)}>{all ? 'Show fewer' : `Show all ${shown.length}`}</button>}
        </div>
      )}
    </section>
  )
}
