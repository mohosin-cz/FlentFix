import { useEffect, useRef, useState } from 'react'
import { DraftMessageButton } from '../comms/DraftMessage'
import {
  DAY, HOUR, PHASES, boardRows, dayStart, flagScore, flagsOf, fmtDay, inr, isInspecting, isLive, isOpen,
  isoOf, phaseOf, readiness, setupFrom, setupTo, until, weekday,
} from '../../utils/billboard'
import './billboard.css'

// The billboard above the /properties list.
//
// One strip of six numbers, each one a question with its answer. Click a
// number and the PIDs behind it open underneath, worst first, with what to do;
// click it again and the billboard is back to one strip. The journey ribbon
// under the numbers does the same per phase. Only one lens is open at a time,
// so the billboard is only as tall as the thing you asked about.
// The open lens is remembered on this device.

const LENS_KEY = 'pulse-billboard-lens'
const readLens = () => { try { return localStorage.getItem(LENS_KEY) } catch { return null } }
const writeLens = (v) => { try { localStorage.setItem(LENS_KEY, v ?? '') } catch { /* private mode */ } }

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0)
const sum = (rows, k) => rows.reduce((n, r) => n + Number(r[k] || 0), 0)
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const pids = (rows, max = 3) => rows.length ? `${rows.slice(0, max).map(r => r.pid).join(', ')}${rows.length > max ? ` +${rows.length - max}` : ''}` : ''
// "OVER BUDGET +69%" and "OVER BUDGET +5%" are the same kind of problem
const flagKind = (label) => label.replace(/ \+\d+%$/, '').replace(/^\d+D LATE$/, 'LATE').replace(/^\d+ DISPUTED$/, 'DISPUTED')

// ── split-flap text: each character flips when it changes ────────────────
function Flap({ text, delay = 0, className = '' }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let spans = el.querySelectorAll('span')
    if (spans.length !== text.length) {
      el.innerHTML = Array.from(text, () => '<span> </span>').join('')
      spans = el.querySelectorAll('span')
    }
    const timers = []
    Array.from(text).forEach((ch, i) => {
      const s = spans[i], want = ch === ' ' ? ' ' : ch
      if (s.textContent === want) return
      timers.push(setTimeout(() => {
        s.classList.remove('flip'); void s.offsetWidth; s.classList.add('flip')
        timers.push(setTimeout(() => { s.textContent = want }, 150))
      }, delay + i * 26 + Math.random() * 70))
    })
    return () => timers.forEach(clearTimeout)
  }, [text, delay])
  return <div ref={ref} className={`bb-cells ${className}`} aria-label={text.trim()} />
}
const pad = (s, n) => (String(s ?? '') + ' '.repeat(n)).slice(0, n).toUpperCase()

function useWidth(ref, key) {
  const [w, setW] = useState(1200)
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [ref, key])
  return w
}

// ── the numbers: what each one is, and the PIDs behind it ────────────────
// Every lens answers one question. `rows` are the PIDs the number counts.
function buildLenses(rows, now) {
  const open = rows.filter(isOpen)
  const board = boardRows(rows, now)
  const live = open.filter(r => isLive(r, now))
  const risk = board.filter(x => x.kind === 'risk')
  const next = board.find(x => x.kind !== 'done' && x.kind !== 'live')

  const flagged = open.map(r => ({ r, f: flagsOf(r, now) })).filter(x => x.f.length).sort((a, b) => flagScore(b.f) - flagScore(a.f))
  const kinds = {}
  flagged.forEach(x => x.f.forEach(f => { const k = flagKind(f.label); kinds[k] = (kinds[k] || 0) + 1 }))
  const topKinds = Object.entries(kinds).sort((a, b) => b[1] - a[1])

  const waiting = open.filter(r => WHO[r.wait]).sort((a, b) => (b.age || 0) - (a.age || 0))

  const priced = open.filter(r => Number(r.offered) > 0)
  const approved = sum(priced, 'approved'), offered = sum(priced, 'offered')
  const pendingRows = priced.filter(r => Number(r.offered) - Number(r.approved || 0) > 0)

  const spentRows = open.filter(r => Number(r.spent) > 0 || Number(r.approved) > 0)
  const spent = sum(open, 'spent'), apprAll = sum(open, 'approved')
  const over = open.filter(r => Number(r.approved) > 0 && Number(r.spent) > Number(r.approved))
  const noFinal = open.filter(r => Number(r.spent) > 0 && !r.final)

  const toInv = open.filter(r => r.code === 'invoice_pending').sort((a, b) => (b.age || 0) - (a.age || 0))

  return [
    {
      key: 'setups', q: 'Setups, next 7 days', v: board.filter(x => x.kind !== 'done').length, unit: 'PIDs',
      tone: live.length ? 'g' : risk.length ? 'r' : '',
      sub: live.length ? `LIVE now · PID ${pids(live)}`
        : next ? `Next: PID ${next.r.pid} ${until(setupFrom(next.r) - now)}${risk.length ? ` · ${risk.length} at risk` : ''}`
          : 'Nothing scheduled',
      tip: 'Properties whose setup day (9:00–18:00) falls in the next 7 days. At risk = setup within 48h with something not ready.',
    },
    {
      key: 'flags', q: 'Need attention', v: flagged.length, unit: `of ${open.length} open`,
      tone: flagged.length ? 'r' : 'g', meter: open.length ? (open.length - flagged.length) / open.length : 0,
      sub: topKinds.length ? topKinds.slice(0, 2).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(' · ') : 'Every open property is on track',
      tip: 'Open properties with at least one problem: not ready for setup, over budget, spent before the estimate was final, setup date passed, disputed items, or late on their step.',
      flagged, kinds: topKinds,
    },
    {
      key: 'waiting', q: 'Ball in their court', v: waiting.length, unit: 'PIDs',
      sub: waiting.length ? `Oldest ${waiting[0].age || 0}d · ${Object.entries(waiting.reduce((m, r) => ({ ...m, [WHO[r.wait]]: (m[WHO[r.wait]] || 0) + 1 }), {})).map(([k, n]) => `${k.toLowerCase()} ${n}`).join(', ')}` : 'Nobody to chase',
      tip: 'The next step is with the landlord, supply or a vendor, not us. Days = how long the step has been open.',
      rows: waiting,
    },
    {
      key: 'approval', q: 'Landlord approved', v: inr(approved), unit: `of ${inr(offered)}`, meter: offered ? approved / offered : 0,
      sub: offered ? `${pct(approved, offered)}% yes · ${inr(offered - approved)} still undecided on ${plural(pendingRows.length, 'PID')}` : 'No estimates sent yet',
      tip: 'Approved = lines the landlord said yes to on the latest estimate. Offered = what the estimate sent to them is worth. The gap is money not yet agreed.',
      rows: pendingRows.sort((a, b) => (Number(b.offered) - Number(b.approved || 0)) - (Number(a.offered) - Number(a.approved || 0))),
    },
    {
      key: 'spend', q: 'Spent vs approved', v: inr(spent), unit: `of ${inr(apprAll)}`, meter: apprAll ? Math.min(1, spent / apprAll) : 0,
      tone: over.length ? 'r' : '',
      sub: `${pct(spent, apprAll)}% used${over.length ? ` · ${over.length} over budget (${pids(over, 2)})` : ''}${noFinal.length ? ` · ${noFinal.length} before final` : ''}`,
      tip: 'Money paid out (property payments) on open properties, against what the landlord approved. Red = a property spent more than its approved value.',
      rows: spentRows.sort((a, b) => (Number(b.spent) / (Number(b.approved) || 1)) - (Number(a.spent) / (Number(a.approved) || 1))),
    },
    {
      key: 'invoice', q: 'Ready to invoice', v: inr(sum(toInv, 'approved')), unit: plural(toInv.length, 'PID'),
      tone: toInv.length ? 'a' : '',
      sub: toInv.length ? `PID ${pids(toInv)} · waiting ${toInv[0].age || 0}d · raise the final invoice` : 'Nothing waiting',
      tip: 'Work is done and closed; the final landlord invoice has not been raised. The value is the approved amount.',
      rows: toInv,
    },
  ]
}

function Tiles({ lenses, lens, setLens }) {
  return (
    <div className="bb-tiles" role="tablist" aria-label="Billboard numbers">
      {lenses.map(l => (
        <button key={l.key} type="button" role="tab" aria-selected={lens === l.key} title={l.tip}
          className={`bb-tile ${lens === l.key ? 'on' : ''} ${l.tone ? `t-${l.tone}` : ''}`}
          onClick={() => setLens(lens === l.key ? null : l.key)}>
          <span className="q">{l.q}<svg className="chev" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="m6 9 6 6 6-6" /></svg></span>
          <span className="v bb-num">{l.v}<small>{l.unit}</small></span>
          {l.meter != null && <span className="bb-meter"><i style={{ width: `${Math.round(l.meter * 100)}%` }} /></span>}
          <span className="s">{l.sub}</span>
        </button>
      ))}
    </div>
  )
}

// the journey as one slim ribbon: phase widths follow how many PIDs sit there
function Ribbon({ rows, now, lens, setLens }) {
  const open = rows.filter(isOpen)
  return (
    <div className="bb-ribbon" aria-label="Open properties by journey phase">
      <span className="lab">Journey</span>
      <div className="bar">
        {PHASES.map((p, i) => {
          const list = open.filter(r => phaseOf(r) === i)
          const bad = list.filter(r => flagsOf(r, now).length).length
          const key = `phase:${i}`
          return (
            <button key={p.key} type="button" className={`seg ${lens === key ? 'on' : ''} ${list.length ? '' : 'empty'}`}
              style={{ flexGrow: Math.max(list.length, 0.6) }} onClick={() => setLens(lens === key ? null : key)}
              title={`${p.key}: ${list.length} open${bad ? `, ${bad} flagged` : ''}`}>
              <span className="n bb-num">{list.length}</span>{p.key}
              {bad > 0 && <i className="bad" style={{ width: `${(bad / list.length) * 100}%` }} />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ── lens bodies ──────────────────────────────────────────────────────────
function Row({ r, onOpen, sub, right, rightSub, bar, tone, tags, action }) {
  return (
    <div className={`bb-row ${tone ? `t-${tone}` : ''}`}>
      <button type="button" className="pid bb-num" onClick={() => onOpen(r.pid)}>{r.pid}</button>
      <button type="button" className="mid" onClick={() => onOpen(r.pid)}>
        <span className="nm">{r.name || '—'}{r.owner && <span> · {r.owner}</span>}</span>
        {sub && <span className="sub">{sub}</span>}
        {tags}
        {bar != null && <span className="bb-meter sm"><i style={{ width: `${Math.min(100, Math.round(bar * 100))}%` }} /></span>}
      </button>
      <span className="rt">
        {right && <b className="bb-num">{right}</b>}
        {rightSub && <small>{rightSub}</small>}
        {action}
      </span>
    </div>
  )
}

function Panel({ title, explain, onClose, children, head }) {
  return (
    <div className="bb-panel">
      <div className="bb-ph-head">
        <div style={{ minWidth: 0 }}>
          <h3>{title}</h3>
          <p>{explain}</p>
        </div>
        {head}
        {onClose && <button type="button" className="bb-x" onClick={onClose} aria-label="Close">×</button>}
      </div>
      {children}
    </div>
  )
}

function FlagsLens({ l, now, onOpen }) {
  const [kind, setKind] = useState(null)
  const list = kind ? l.flagged.filter(x => x.f.some(f => flagKind(f.label) === kind)) : l.flagged
  return (
    <>
      {l.kinds.length > 1 && (
        <div className="bb-chips">
          <button type="button" className={!kind ? 'on' : ''} onClick={() => setKind(null)}>All <b>{l.flagged.length}</b></button>
          {l.kinds.map(([k, n]) => <button type="button" key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(kind === k ? null : k)}>{k.toLowerCase()} <b>{n}</b></button>)}
        </div>
      )}
      {list.length === 0 && <div className="bb-clear">Nothing on fire. Every open property is on track.</div>}
      <div className="bb-list">
        {list.map(({ r, f }) => (
          <Row key={r.pid} r={r} onOpen={onOpen} sub={f[0].why} tone={f[0].tone === 'r' ? 'r' : ''}
            tags={<span className="bb-tags">{f.map(x => <span key={x.label} className={`bb-tg ${x.tone}`}>{x.label}</span>)}</span>}
            right={setupFrom(r) && setupFrom(r) > now ? until(setupFrom(r) - now).replace('in ', '') : `${r.age || 0}d`}
            rightSub={setupFrom(r) && setupFrom(r) > now ? 'to setup' : 'on step'} />
        ))}
      </div>
    </>
  )
}

const WHO = { landlord: 'Landlord', supply: 'Supply', vendor: 'Vendors' }

function LensBody({ lensKey, l, rows, now, onOpen, width }) {
  if (lensKey === 'setups') return <SetupBoard rows={rows} now={now} onOpen={onOpen} width={width} />
  if (lensKey === 'flags') {
    return <Panel title="Need attention" explain="Worst first. The first line is the most serious problem; tags list everything wrong with the property. Filter by kind of problem.">
      <FlagsLens l={l} now={now} onOpen={onOpen} />
    </Panel>
  }
  if (lensKey === 'waiting') {
    return <Panel title="Ball in their court" explain="We are waiting on someone outside the team. Oldest first; Nudge drafts the follow-up message.">
      {l.rows.length === 0 && <div className="bb-clear">Nobody is waiting on anyone.</div>}
      <div className="bb-list">
        {l.rows.map(r => <Row key={r.pid} r={r} onOpen={onOpen} tone={r.urg === 'overdue' ? 'r' : ''}
          sub={<><b className="who">{WHO[r.wait]}</b> · {r.n_items ? `${r.n_ok} of ${r.n_items} items approved · ${inr(r.approved || 0)} of ${inr(r.offered)}` : r.stage}</>}
          right={`${r.age || 0}d`} rightSub="silent" action={<DraftMessageButton pid={r.pid} code={r.code} label="Nudge" compact />} />)}
      </div>
    </Panel>
  }
  if (lensKey === 'approval') {
    return <Panel title="Landlord approved" explain="Per PID: what the landlord said yes to against what we offered on the latest estimate. Biggest undecided amount first; that's the money to chase.">
      {l.rows.length === 0 && <div className="bb-clear">Every offered line is decided.</div>}
      <div className="bb-list">
        {l.rows.map(r => {
          const gap = Number(r.offered) - Number(r.approved || 0)
          return <Row key={r.pid} r={r} onOpen={onOpen} bar={Number(r.approved || 0) / Number(r.offered)}
            sub={`${r.n_ok} of ${r.n_items} lines approved · ${inr(r.approved || 0)} of ${inr(r.offered)} · ${r.stage}`}
            right={inr(gap)} rightSub="undecided"
            action={r.wait === 'landlord' ? <DraftMessageButton pid={r.pid} code={r.code} label="Nudge" compact /> : null} />
        })}
      </div>
    </Panel>
  }
  if (lensKey === 'spend') {
    return <Panel title="Spent vs approved" explain="Per PID: money paid out against the approved value. Highest % first. Red = over budget; ‘before final’ = paid while the estimate could still change.">
      {l.rows.length === 0 && <div className="bb-clear">No spend on open properties yet.</div>}
      <div className="bb-list">
        {l.rows.map(r => {
          const a = Number(r.approved || 0), s = Number(r.spent || 0), isOver = a > 0 && s > a
          return <Row key={r.pid} r={r} onOpen={onOpen} bar={a ? s / a : s ? 1 : 0} tone={isOver ? 'r' : ''}
            sub={`${inr(s)} spent of ${inr(a)} approved${!r.final && s > 0 ? ' · before final' : ''} · ${r.stage}`}
            right={a ? `${pct(s, a)}%` : '—'} rightSub={isOver ? `+${inr(s - a)} over` : a ? `${inr(a - s)} left` : 'no approval'} />
        })}
      </div>
    </Panel>
  }
  if (lensKey === 'invoice') {
    return <Panel title="Ready to invoice" explain="Work is closed and the final landlord invoice hasn't been raised. Open the PID and raise it from the invoice step.">
      {l.rows.length === 0 && <div className="bb-clear">Nothing waiting to be invoiced.</div>}
      <div className="bb-list">
        {l.rows.map(r => <Row key={r.pid} r={r} onOpen={onOpen} sub={`${r.n_ok} approved lines · spent ${inr(r.spent)} · ${r.stage}`}
          right={inr(r.approved)} rightSub={`waiting ${r.age || 0}d`} tone={r.urg === 'overdue' ? 'r' : ''} />)}
      </div>
    </Panel>
  }
  if (lensKey?.startsWith('phase:')) {
    const i = Number(lensKey.slice(6)), p = PHASES[i]
    const list = rows.filter(r => isOpen(r) && phaseOf(r) === i)
      .map(r => ({ r, f: flagsOf(r, now) })).sort((a, b) => flagScore(b.f) - flagScore(a.f) || (b.r.age || 0) - (a.r.age || 0))
    return <Panel title={`Journey · ${p.key}`} explain={`Open properties on steps ${p.from}–${p.to}. Flagged first, then the longest on their step.`}>
      {list.length === 0 && <div className="bb-clear">No open property is in {p.key.toLowerCase()} right now.</div>}
      <div className="bb-list">
        {list.map(({ r, f }) => <Row key={r.pid} r={r} onOpen={onOpen} sub={r.stage} tone={f.length ? 'r' : isLive(r, now) ? 'g' : ''}
          tags={f.length ? <span className="bb-tags">{f.map(x => <span key={x.label} className={`bb-tg ${x.tone}`}>{x.label}</span>)}</span>
            : isInspecting(r) ? <span className="bb-tags"><span className="bb-tg b">INSPECTING</span></span> : null}
          right={`${r.age || 0}d`} rightSub="on step" />)}
      </div>
    </Panel>
  }
  return null
}

// ── the setup board: split-flap, as tall as its rows ─────────────────────
function SetupBoard({ rows, now, onOpen, width }) {
  const b = boardRows(rows, now)
  const nameLen = width < 720 ? 13 : width < 1100 ? 24 : 30
  const live = rows.filter(r => isLive(r, now))
  const next = rows.filter(r => isOpen(r) && setupFrom(r) > now).sort((a, c) => setupFrom(a) - setupFrom(c))[0]
  const hhmm = (ms) => `${String(Math.min(99, Math.floor(ms / HOUR))).padStart(2, '0')}:${String(Math.floor((ms % HOUR) / 60e3)).padStart(2, '0')}`
  let clock = null
  if (live.length) {
    const r = live[0]
    clock = { l: 'LEFT TODAY', b: `till 18:00 · ${live.reduce((n, x) => n + (x.onsite || 0), 0)} on site · ${r.closed}/${r.items} items closed`, t: hhmm(setupTo(r) - now) }
  } else if (next) {
    clock = { l: `NEXT · PID ${next.pid}`, b: `${weekday(next.setup)} ${fmtDay(next.setup)}, 9:00`, t: hhmm(setupFrom(next) - now) }
  }
  const today = dayStart(isoOf(now))
  const hand = rows.filter(r => isOpen(r) && r.handover && !r.handed && dayStart(r.handover) >= today && dayStart(r.handover) < today + 7 * DAY)
    .sort((a, c) => a.handover.localeCompare(c.handover))
  return (
    <div className="bb-set">
      <div className="bb-set-head">
        <div style={{ minWidth: 0 }}>
          <h3>Setup board</h3>
          <p>Setup day runs 9:00–18:00. Bars = 5 checks before setup: estimate final · work orders · vendors · dates · WiFi/RO/pest.</p>
        </div>
        {clock && (
          <div className="bb-clock">
            <BigClock text={clock.t} />
            <div className="lbl">{clock.l}<b>{clock.b}</b></div>
          </div>
        )}
      </div>
      {b.length === 0 && <div className="bb-fempty">No setups in the next 7 days.</div>}
      {b.map((x, i) => {
        const rd = readiness(x.r)
        const label = x.kind === 'live' ? <><b />LIVE · {x.r.onsite || 0} ON SITE</>
          : x.kind === 'risk' ? 'AT RISK' : x.kind === 'board' ? 'BOARDING' : x.kind === 'done' ? 'DAY DONE' : 'SCHEDULED'
        return (
          <button type="button" key={x.r.pid} className="bb-frow" onClick={() => onOpen(x.r.pid)}
            title={rd.map(c => `${c.ok ? '✓' : '✗'} ${c.key}`).join('\n')}>
            <Flap className="bb-fwhen" text={pad(x.when, 7)} delay={i * 240} />
            <Flap className="bb-fpid" text={pad(x.r.pid, 4)} delay={i * 240 + 90} />
            <Flap className="bb-fname" text={pad(x.r.name, nameLen)} delay={i * 240 + 180} />
            <span className="bb-pips" aria-label={`${rd.filter(c => c.ok).length} of 5 ready`}>
              {rd.map(c => <i key={c.key} className={c.ok ? 'ok' : (x.kind === 'live' || x.kind === 'done') ? '' : 'no'} />)}
            </span>
            <span className={`bb-status bb-st-${x.kind}`}>{label}</span>
            {x.kind === 'live' && <span className="bb-dayline"><i style={{ width: `${Math.round(x.day * 100)}%` }} /></span>}
            {x.why && <span className="bb-fwhy">{x.why}</span>}
          </button>
        )
      })}
      {hand.length > 0 && (
        <div className="bb-hand">
          <span>HANDOVERS THIS WEEK</span>
          {hand.map(r => <button type="button" key={r.pid} onClick={() => onOpen(r.pid)}><b className="bb-num">{r.pid}</b> {weekday(r.handover)} {new Date(`${r.handover}T12:00:00`).getDate()}</button>)}
        </div>
      )}
    </div>
  )
}
function BigClock({ text }) {
  const ref = useRef(null)
  useEffect(() => { ref.current?.querySelectorAll('span')[2]?.classList.add('sep') })
  return <div ref={ref}><Flap className="bb-bigc" text={text} /></div>
}

export default function Billboard({ data, onOpen }) {
  const { rows, now, loading, error } = data
  const rootRef = useRef(null)
  const [lens, setLensState] = useState(() => { const v = readLens(); return v === null ? 'setups' : v || null })
  const setLens = (v) => { setLensState(v); writeLens(v) }
  const width = useWidth(rootRef, `${loading}${rows.length > 0}`)
  const [tv, setTv] = useState(false)

  useEffect(() => {
    if (!tv) return
    const onKey = (e) => { if (e.key === 'Escape') setTv(false) }
    const onFs = () => { if (!document.fullscreenElement) setTv(false) }
    window.addEventListener('keydown', onKey)
    document.addEventListener('fullscreenchange', onFs)
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('fullscreenchange', onFs) }
  }, [tv])
  const enterTv = () => { setTv(true); rootRef.current?.requestFullscreen?.().catch(() => {}) }
  const exitTv = () => { setTv(false); if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}) }

  if (error) return <div className="bb-root"><div className="bb-card" style={{ fontSize: 13, color: 'var(--text-dim, #9394a8)' }}>Billboard unavailable — {error}</div></div>
  if (loading && !rows.length) return <div className="bb-root" ref={rootRef}><div className="bb-card" style={{ height: 120 }} /></div>
  const go = (pid) => { if (tv) exitTv(); onOpen(pid) }
  const lenses = buildLenses(rows, now)
  const byKey = Object.fromEntries(lenses.map(l => [l.key, l]))
  // TV shows the two things a room needs: the setup board and what's on fire
  const shown = tv ? ['setups', 'flags'] : lens ? [lens] : []

  return (
    <section className={`bb-root ${tv ? 'tv' : ''}`} ref={rootRef} aria-label="Properties billboard">
      <div className="bb-tvhead">
        <h2>Properties <em>· Live</em></h2>
        <span className="bb-num" style={{ color: 'var(--text-muted, #6b6d82)', fontSize: 13 }}>
          {new Date(now).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}
        </span>
        <button type="button" className="bb-btn" style={{ marginLeft: 'auto' }} onClick={exitTv}>Exit TV · Esc</button>
      </div>
      <div className="bb-card bb-strip">
        <Tiles lenses={lenses} lens={tv ? null : lens} setLens={setLens} />
        <div className="bb-foot">
          <Ribbon rows={rows} now={now} lens={lens} setLens={setLens} />
          <div className="bb-tools">
            {lens && !tv && <button type="button" className="bb-btn" onClick={() => setLens(null)} title="Close the open panel">Collapse</button>}
            {!tv && <button type="button" className="bb-btn" onClick={enterTv} title="Full-screen billboard for the office screen">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>TV
            </button>}
          </div>
        </div>
      </div>
      {shown.map(k => (
        <div key={k} className="bb-lens">
          <LensBody lensKey={k} l={byKey[k]} rows={rows} now={now} onOpen={go} width={width} />
        </div>
      ))}
    </section>
  )
}
