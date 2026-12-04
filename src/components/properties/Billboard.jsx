import { useEffect, useRef, useState } from 'react'
import { DraftMessageButton } from '../comms/DraftMessage'
import {
  DAY, HOUR, PHASES, boardRows, dayStart, flagScore, flagsOf, fmtDay, inr, isInspecting, isLive, isOpen,
  isoOf, phaseOf, readiness, setupFrom, setupTo, weekday,
} from '../../utils/billboard'
import './billboard.css'

// The billboard above the /properties list: the four numbers, the setup
// board, red flags, the journey at a glance, who we're waiting on, and the
// week ahead. Everything is computed from properties_billboard() by the
// shared rules in utils/billboard.js. Hide is remembered on this device.

const HIDE_KEY = 'pulse-billboard-hidden'
const readHidden = () => { try { return localStorage.getItem(HIDE_KEY) === '1' } catch { return false } }
const writeHidden = (v) => { try { localStorage.setItem(HIDE_KEY, v ? '1' : '0') } catch { /* private mode */ } }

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

// ── pieces ───────────────────────────────────────────────────────────────
function Kpis({ open, now, hidden, onHide, onTv }) {
  const approved = open.reduce((n, r) => n + Number(r.approved || 0), 0)
  const offered = open.reduce((n, r) => n + Number(r.offered || 0), 0)
  const spent = open.reduce((n, r) => n + Number(r.spent || 0), 0)
  const toInv = open.filter(r => r.code === 'invoice_pending')
  const ok = open.filter(r => !flagsOf(r, now).length).length
  const tools = (
    <div className="bb-kpi tools">
      {!hidden && <button type="button" className="bb-btn" onClick={onTv} title="Full-screen billboard for the office screen">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>TV
      </button>}
      <button type="button" className="bb-btn" onClick={onHide}>{hidden ? 'Show billboard' : 'Hide'}</button>
    </div>
  )
  if (hidden) {
    return (
      <div className="bb-card bb-kpis">
        <div className="bb-kpi sum">
          <span><b className="bb-num">{ok}/{open.length}</b> on track</span>
          <span><b className="bb-num">{open.length - ok}</b> red flags</span>
          <span><b className="bb-num">{inr(approved)}</b> approved in flight</span>
        </div>
        {tools}
      </div>
    )
  }
  return (
    <div className="bb-card bb-kpis">
      <div className="bb-kpi">
        <div className="l">On track</div>
        <div className="v bb-num">{ok}<small> / {open.length}</small></div>
        <div className="bb-meter"><i style={{ width: `${open.length ? (ok / open.length) * 100 : 0}%` }} /></div>
      </div>
      <div className="bb-kpi" title="Sum of approved estimate lines on open properties">
        <div className="l">Approved, in flight</div>
        <div className="v bb-num">{inr(approved)}</div>
        <div className="s">{offered ? `${Math.round((approved / offered) * 100)}% of ${inr(offered)} offered to landlords` : 'nothing offered yet'}</div>
      </div>
      <div className="bb-kpi">
        <div className="l">Spent on open PIDs</div>
        <div className="v bb-num">{inr(spent)}</div>
        <div className="s">{approved ? `${Math.round((spent / approved) * 100)}% of what's approved` : 'no approved value yet'}</div>
      </div>
      <div className="bb-kpi" title="Approved value on properties waiting for their final landlord invoice">
        <div className="l">Ready to invoice</div>
        <div className="v bb-num">{inr(toInv.reduce((n, r) => n + Number(r.approved || 0), 0))}</div>
        <div className="s">{toInv.length ? `${toInv.map(r => `PID ${r.pid}`).join(', ')} · no final invoice` : 'nothing waiting'}</div>
      </div>
      {tools}
    </div>
  )
}

function SetupBoard({ rows, now, onOpen, width }) {
  const b = boardRows(rows, now)
  const nameLen = width < 720 ? 13 : width < 1180 ? 30 : 22
  const live = rows.filter(r => isLive(r, now))
  const next = rows.filter(r => isOpen(r) && setupFrom(r) > now).sort((a, c) => setupFrom(a) - setupFrom(c))[0]
  const hhmm = (ms) => `${String(Math.min(99, Math.floor(ms / HOUR))).padStart(2, '0')}:${String(Math.floor((ms % HOUR) / 60e3)).padStart(2, '0')}`
  let clock = null
  if (live.length) {
    const r = live[0]
    clock = { l1: 'LIVE NOW', b1: `PID ${live.map(x => x.pid).join(', ')} · ${live.reduce((n, x) => n + (x.onsite || 0), 0)} vendors on site`,
      t: hhmm(setupTo(r) - now), l2: 'LEFT TODAY', b2: `till 18:00 · ${r.closed}/${r.items} items closed` }
  } else if (next) {
    clock = { l1: 'NEXT SETUP', b1: `PID ${next.pid} · ${next.name || ''}`, t: hhmm(setupFrom(next) - now), l2: 'HRS : MIN', b2: `${weekday(next.setup)} ${fmtDay(next.setup)}, 9:00` }
  }
  return (
    <div className="bb-card bb-set">
      <div className="bb-ct"><h3>Setup board</h3><span className="bb-big bb-num">{b.length}</span></div>
      <div className="bb-fhead bb-num"><span>WHEN</span><span>PID</span><span>PROPERTY</span><span>READY</span><span>STATUS</span></div>
      {b.length === 0 && <div className="bb-fempty">No setups in the next 7 days.</div>}
      {b.map((x, i) => {
        const rd = readiness(x.r)
        const label = x.kind === 'live' ? <><b />LIVE · {x.r.onsite || 0} ON SITE</>
          : x.kind === 'risk' ? 'AT RISK' : x.kind === 'board' ? 'BOARDING' : x.kind === 'done' ? 'DAY DONE · 18:00' : 'SCHEDULED'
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
      <div className="bb-fnote">
        <span>Ready = estimate final · work orders · vendors · dates · utilities</span>
        <span><i style={{ background: '#7fbf95' }} />done</span><span><i style={{ background: '#e58f83' }} />missing</span>
      </div>
      {clock && (
        <div className="bb-clock">
          <div className="lbl">{clock.l1}<b>{clock.b1}</b></div>
          <BigClock text={clock.t} />
          <div className="lbl">{clock.l2}<b>{clock.b2}</b></div>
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

function RedFlags({ rows, now, onOpen }) {
  const list = rows.map(r => ({ r, f: flagsOf(r, now) })).filter(x => x.f.length).sort((a, b) => flagScore(b.f) - flagScore(a.f))
  const show = list.slice(0, 4)
  return (
    <div className="bb-card bb-flag">
      <div className="bb-ct"><span className="bb-dot" /><h3>Red flags</h3><span className="bb-big bb-num">{list.length}</span></div>
      {show.length === 0 && <div className="bb-clear">Nothing on fire. Every open property is on track.</div>}
      <div>
        {show.map(({ r, f }) => (
          <button type="button" key={r.pid} className="bb-fl" onClick={() => onOpen(r.pid)}>
            <span className="pid bb-num">{r.pid}</span>
            <span style={{ minWidth: 0 }}>
              <div className="nm">{r.name} <span>· {r.owner}</span></div>
              <div className="why">{f[0].why}</div>
              <div className="bb-tags">{f.map(x => <span key={x.label} className={`bb-tg ${x.tone}`}>{x.label}</span>)}</div>
            </span>
          </button>
        ))}
      </div>
      {list.length > show.length && <div className="bb-more">+{list.length - show.length} more, marked red in the list below</div>}
    </div>
  )
}

function Journey({ rows, now, onOpen }) {
  const open = rows.filter(isOpen)
  return (
    <div className="bb-card bb-riv">
      <div className="bb-ct"><h3>Journey</h3><span className="bb-hint">{open.length} open · {rows.length - open.length} closed</span></div>
      <div className="bb-river">
        {PHASES.map((p, i) => {
          const list = open.filter(r => phaseOf(r) === i)
          return (
            <div key={p.key} className="bb-ph">
              <div className="h">{p.key}<b className="bb-num">{list.length}</b></div>
              <div className="tok">
                {list.length === 0 && <span style={{ fontSize: 11, color: 'var(--text-muted, #6b6d82)' }}>—</span>}
                {list.map(r => {
                  const c = isLive(r, now) ? 'live' : isInspecting(r) ? 'insp' : flagsOf(r, now).length ? 'bad' : 'ok'
                  return <button type="button" key={r.pid} className={`bb-tk ${c}`} title={`${r.name} — ${r.stage}`} onClick={() => onOpen(r.pid)}>{r.pid}</button>
                })}
              </div>
            </div>
          )
        })}
      </div>
      <div className="bb-rfoot">
        <span><span className="bb-dot" style={{ background: 'var(--green, #6f9a7e)' }} />on track</span>
        <span><span className="bb-dot" style={{ background: 'var(--red, #b0645b)' }} />red flag</span>
        <span><span className="bb-dot" style={{ background: 'var(--bb-blue)' }} />inspecting</span>
      </div>
    </div>
  )
}

const WHO = { landlord: 'Landlord', supply: 'Supply', vendor: 'Vendors' }
function Waiting({ rows, onOpen }) {
  const all = rows.filter(r => isOpen(r) && WHO[r.wait]).sort((a, b) => (b.age || 0) - (a.age || 0))
  const show = all.slice(0, 4)
  return (
    <div className="bb-card bb-wait">
      <div className="bb-ct"><h3>Waiting on others</h3><span className="bb-hint">ball in their court</span></div>
      {show.length === 0 && <div className="bb-clear">Nobody is waiting on anyone.</div>}
      <div>
        {show.map(r => (
          <div key={r.pid} className="bb-wl">
            <button type="button" className="pid" onClick={() => onOpen(r.pid)}>{r.pid}</button>
            <div style={{ minWidth: 0 }}>
              <div className="who">{WHO[r.wait]} <span>· {r.name}</span></div>
              <div className="what">{r.n_items ? `${r.n_ok} of ${r.n_items} items approved · ${inr(r.approved || 0)} of ${inr(r.offered)}` : r.stage}</div>
            </div>
            <div className="age">
              <b className="bb-num" style={{ color: r.urg === 'overdue' ? 'var(--red, #b0645b)' : 'var(--text, #e8e8f0)' }}>{r.age || 0}d</b>
              <small>SILENT</small>
              <DraftMessageButton pid={r.pid} code={r.code} label="Nudge" compact />
            </div>
          </div>
        ))}
      </div>
      {all.length > show.length && <div className="bb-more">+{all.length - show.length} more</div>}
    </div>
  )
}

function Week({ rows, now, onOpen }) {
  const today = dayStart(isoOf(now))
  const days = Array.from({ length: 7 }, (_, i) => isoOf(today + i * DAY + 12 * HOUR))
  return (
    <div className="bb-card bb-week">
      <div className="bb-ct"><h3>This week</h3><span className="bb-hint">setups 9:00–18:00 · handovers</span></div>
      <div className="bb-weekrow">
        {days.map((d, i) => {
          const ev = []
          for (const r of rows) {
            if (!isOpen(r)) continue
            if (r.setup === d) {
              const risk = flagsOf(r, now).some(x => x.label === 'NOT READY')
              ev.push(<button type="button" key={`s${r.pid}`} className={`bb-evt setup ${isLive(r, now) ? 'live' : ''} ${risk ? 'risk' : ''}`} onClick={() => onOpen(r.pid)}><b>{r.pid}</b> setup · 9–6<div>{r.name}</div></button>)
            }
            if (r.handover === d && !r.handed) {
              ev.push(<button type="button" key={`h${r.pid}`} className="bb-evt hand" onClick={() => onOpen(r.pid)}><b>{r.pid}</b> handover<div>{r.name}</div></button>)
            }
          }
          const dt = new Date(`${d}T12:00:00`)
          return (
            <div key={d} className={`bb-day ${i === 0 ? 'today' : ''}`}>
              <div className="dh">{i === 0 ? 'Today' : dt.toLocaleDateString('en-IN', { weekday: 'short' })} <b className="bb-num">{dt.getDate()}</b></div>
              <div className="ev">{ev.length ? ev : <div className="none">Nothing planned</div>}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function Billboard({ data, onOpen }) {
  const { rows, now, loading, error } = data
  const rootRef = useRef(null)
  const [hidden, setHidden] = useState(readHidden)
  const width = useWidth(rootRef, `${loading}${hidden}${rows.length > 0}`)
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
  if (loading && !rows.length) return <div className="bb-root" ref={rootRef}><div className="bb-card" style={{ height: 86 }} /></div>
  const open = rows.filter(isOpen)
  const go = (pid) => { if (tv) exitTv(); onOpen(pid) }

  return (
    <section className={`bb-root ${hidden ? 'hidden' : ''} ${tv ? 'tv' : ''}`} ref={rootRef} aria-label="Properties billboard">
      <div className="bb-tvhead">
        <h2>Properties <em>· Live</em></h2>
        <span className="bb-num" style={{ color: 'var(--text-muted, #6b6d82)', fontSize: 13 }}>
          {new Date(now).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}
        </span>
        <button type="button" className="bb-btn" style={{ marginLeft: 'auto' }} onClick={exitTv}>Exit TV · Esc</button>
      </div>
      <div className="bb-grid">
        <Kpis open={open} now={now} hidden={hidden} onTv={enterTv} onHide={() => { setHidden(h => { writeHidden(!h); return !h }) }} />
        {!hidden && <>
          <div className="bb-col-l">
            <SetupBoard rows={rows} now={now} onOpen={go} width={width} />
            <Journey rows={rows} now={now} onOpen={go} />
            <Week rows={rows} now={now} onOpen={go} />
          </div>
          <div className="bb-col-r">
            <RedFlags rows={rows} now={now} onOpen={go} />
            <Waiting rows={rows} onOpen={go} />
          </div>
        </>}
      </div>
    </section>
  )
}
