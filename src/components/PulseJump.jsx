import { useState, useRef, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { useIsMobile } from '../hooks/useIsMobile'
import { isAdmin } from '../utils/vendorHub'
import { openCommand } from './command/commandStore'

// The "pulse" wordmark, and the way from any page to any other.
//
//   click   still Home — a heartbeat, then go. That never changed.
//   hover   a panel unfolds out of the wordmark with every page in it, so
//           Vendor management → Properties is one move instead of two.
//   touch   no hover, so a small arrow beside the wordmark opens the same
//           list as a sheet from the bottom.
//   keys    Down from the wordmark opens it · arrows move · Esc closes.
//
// Used by both header styles: AppHeader (the full nav bar) and HomeMark (the
// "pulse /" breadcrumb on pages with their own bar). The panel is portalled to
// <body> and positioned against the wordmark, because those bars differ in
// overflow, stacking and stickiness and none of that should matter here.
//
// Staff only. Without a session the wordmark is the plain Home button it
// always was — a few of the pages that carry it can be opened signed out.

// ─── the pages ───────────────────────────────────────────────────────────────
// Paths are the router's; chords are the command palette's (CommandPalette.jsx).
// `admin` rows are shown only to the Pulse admin — those pages turn everyone
// else away, and a door that opens onto "admins only" is worse than no door.

const ICON = {
  home:    <><path d="M2.5 7.5 8 3l5.5 4.5V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5z" /><path d="M6.5 13.5V10h3v3.5" /></>,
  tasks:   <><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="m5.3 8.2 1.9 1.9 3.6-4" /></>,
  meet:    <><path d="M2.5 4.5A1.5 1.5 0 0 1 4 3h8a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 12 11H7.5l-3 2.5V11H4a1.5 1.5 0 0 1-1.5-1.5z" /><path d="M5.5 6h5M5.5 8.2h3" /></>,
  inspect: <><circle cx="7" cy="7" r="4.2" /><path d="m10.2 10.2 3.3 3.3" /></>,
  props:   <path d="M3 13.5v-10h6v10M9 6.5h4v7M2 13.5h12M5 6h2M5 8.5h2M5 11h2" />,
  cal:     <><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></>,
  bell:    <path d="M4 11V7.5a4 4 0 0 1 8 0V11l1 1.5H3zM6.8 14h2.4" />,
  sun:     <><circle cx="8" cy="8" r="2.8" /><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" /></>,
  bolt:    <path d="M9 1.8 3.8 9h3.6L7 14.2 12.2 7H8.6z" />,
  people:  <><circle cx="6" cy="5.5" r="2.3" /><path d="M1.8 13.5c0-2.4 1.9-4 4.2-4s4.2 1.6 4.2 4" /><circle cx="11.3" cy="6" r="1.8" /><path d="M11.6 9.6c1.6.2 2.7 1.5 2.7 3.4" /></>,
  box:     <><path d="M2.5 5 8 2.2 13.5 5v6L8 13.8 2.5 11z" /><path d="M2.5 5 8 7.8 13.5 5M8 7.8v6" /></>,
  clip:    <><rect x="3.5" y="3" width="9" height="11" rx="1.3" /><path d="M6 3V2h4v1M6 7h4M6 9.5h4M6 12h2.5" /></>,
  book:    <path d="M8 4c-.6-.7-1.5-1-2.6-1H2.5v9.5h3c1 0 1.9.3 2.5 1 .6-.7 1.5-1 2.5-1h3V3h-2.9C9.5 3 8.6 3.3 8 4zM8 4v9.5" />,
  rupee:   <path d="M5 3h6M5 5.8h6M5 3h2.2a2.8 2.8 0 0 1 0 5.6H5l4.5 5" />,
  list:    <><path d="M6 4h7.5M6 8h7.5M6 12h7.5" /><circle cx="3" cy="4" r=".7" /><circle cx="3" cy="8" r=".7" /><circle cx="3" cy="12" r=".7" /></>,
  archive: <><rect x="2" y="3" width="12" height="3.2" rx=".8" /><path d="M3 6.2v6.3a.8.8 0 0 0 .8.8h8.4a.8.8 0 0 0 .8-.8V6.2M6.5 9h3" /></>,
  bin:     <path d="M3 4.5h10M6.500 4.500V3h3v1.500M4.200 4.500l.6 8.300a.800.800 0 0 0 .800.700h4.800a.800.800 0 0 0 .800-.700l.6-8.300M6.800 7v4M9.200 7v4" />,
  bars:    <path d="M3 13.5v-5M6.5 13.5V4M10 13.5V7M13.5 13.5v-11" />,
  pie:     <><circle cx="8" cy="8" r="5.5" /><path d="M8 2.5V8h5.5" /></>,
  wallet:  <><rect x="2" y="4" width="12" height="9" rx="1.5" /><path d="M2 6.800h12M10.500 10h1.500" /></>,
  gauge:   <path d="M2.5 12a5.5 5.5 0 0 1 11 0M8 12l2.5-3.5" />,
  grid:    <><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" /><rect x="9" y="9" width="4.5" height="4.5" rx="1" /></>,
}

const GROUPS = [
  { name: 'Daily', items: [
    { label: 'Home',     path: '/',         icon: 'home', chord: 'G H' },
    { label: 'Tasks',    path: '/tasks',    icon: 'tasks' },
    { label: 'Meetings', path: '/meetings', icon: 'meet' },
    { label: 'Calendar', path: '/calendar', icon: 'cal' },
    { label: 'Alerts',   path: '/alerts',   icon: 'bell' },
    { label: 'Your day', path: '/digest',   icon: 'sun' },
  ] },
  { name: 'Properties', items: [
    { label: 'Properties',     path: '/properties',         icon: 'props',   chord: 'G P' },
    { label: 'New inspection', path: '/inspections/new',    icon: 'inspect', chord: 'N I' },
    { label: 'Utilities',      path: '/utilities',          icon: 'bolt',    chord: 'G U' },
    { label: 'Work order',     path: '/work-order',         icon: 'clip' },
    { label: 'Archive',        path: '/properties/archive', icon: 'archive' },
    { label: 'Bin',            path: '/properties/bin',     icon: 'bin' },
  ] },
  { name: 'Operations', items: [
    { label: 'Vendor management', path: '/vendors',             icon: 'people', chord: 'G V' },
    { label: 'Inventory',         path: '/inventory',           icon: 'box' },
    { label: 'Rate card',         path: '/inventory/public-rc', icon: 'rupee' },
    { label: 'SOPs',              path: '/sops',                icon: 'book' },
    { label: 'Task catalogue',    path: '/admin/tasks',         icon: 'list', admin: true },
  ] },
  { name: 'Analytics', items: [
    { label: 'Payments analytics',  path: '/properties/payments',       icon: 'bars', chord: 'G A' },
    { label: 'Vendor analytics',    path: '/vendors/analytics',         icon: 'pie' },
    { label: 'Payroll analytics',   path: '/vendors/payroll/analytics', icon: 'wallet' },
    { label: 'Inventory dashboard', path: '/inventory/dashboard',       icon: 'grid' },
    { label: 'Team load',           path: '/team/load',                 icon: 'gauge', admin: true },
  ] },
]
const SETTINGS = [
  { label: 'Notifications',  path: '/settings/notifications' },
  { label: 'Connect Claude', path: '/settings/mcp' },
]
const EVERY_PATH = [...GROUPS.flatMap(g => g.items), ...SETTINGS].map(i => i.path)

// Longest prefix wins, so /vendors/analytics marks "Vendor analytics" and not
// "Vendor management" — "here" must land on exactly one row.
function herePath(pathname) {
  return EVERY_PATH
    .filter(p => (p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(p + '/')))
    .sort((a, b) => b.length - a.length)[0] || null
}

const OPEN_MS = 110    // long enough that a cursor passing over the wordmark opens nothing
const CLOSE_MS = 240   // long enough to cross from the wordmark into the list
const PICK_MS = 150    // the row answers before the page changes
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '')
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

// ─── the heartbeat on tap (unchanged, moved here from HomeMark) ──────────────
const PULSE_POP_CSS = `
@keyframes pulse-pop { 0% { transform: scale(1) } 45% { transform: scale(1.35) } 100% { transform: scale(1) } }
.pulse-pop { animation: pulse-pop 320ms cubic-bezier(.3,1.6,.5,1); display: inline-block; transform-origin: center }
@media (prefers-reduced-motion: reduce) { .pulse-pop { animation: none } }`

function usePulseHome() {
  const navigate = useNavigate()
  const [pop, setPop] = useState(0)
  const go = () => {
    setPop(n => n + 1)
    setTimeout(() => navigate('/'), reducedMotion() ? 0 : 200)
  }
  return { pop, go }
}

// ─── styles ──────────────────────────────────────────────────────────────────
const CSS = `
.pj-wrap { display: inline-flex; align-items: center; flex-shrink: 0; }
.pj-mark { position: relative; display: flex; align-items: center; background: none; border: 0; cursor: pointer; border-radius: 7px; transition: color .16s; -webkit-tap-highlight-color: transparent; }
.pj-mark .pulse-title { display: inline-block; }
.pj-mark.is-quiet { color: var(--text-muted, #6b6d82); }
.pj-mark.is-quiet .pulse-title { color: inherit; }
.pj-mark.is-quiet:hover, .pj-wrap.is-open .pj-mark.is-quiet { color: var(--text, #e8e8f0); }
.pj-word { position: relative; display: inline-block; transition: transform .3s cubic-bezier(.3,1.5,.5,1); }
.pj-wrap.is-open .pj-word { transform: scale(1.06); }
/* a gold line draws under the wordmark while the panel is out */
.pj-mark.has-jump .pj-word::after { content: ""; position: absolute; left: 0; right: 0; bottom: -5px; height: 2px; border-radius: 2px; background: var(--accent, #c8963e); transform: scaleX(0); transform-origin: left; transition: transform .3s cubic-bezier(.16,1,.3,1); }
.pj-wrap.is-open .pj-mark.has-jump .pj-word::after { transform: scaleX(1); }
.pj-mark:focus-visible, .pj-caret:focus-visible { outline: 2px solid var(--accent, #c8963e); outline-offset: 2px; }

/* the door on anything without a cursor */
.pj-caret { display: none; width: 30px; height: 30px; margin-left: 0; align-items: center; justify-content: center; background: none; border: 0; border-radius: 8px; color: var(--text-muted, #6b6d82); cursor: pointer; -webkit-tap-highlight-color: transparent; }
.pj-caret svg { transition: transform .3s cubic-bezier(.3,1.5,.5,1); }
.pj-wrap.is-open .pj-caret svg { transform: rotate(180deg); }
@media (max-width: 640px) { .pj-caret { display: inline-flex; } }
@media (hover: none) { .pj-caret { display: inline-flex; } }

.pj-root { --pj-spring: cubic-bezier(.16, 1, .3, 1); --pj-snap: cubic-bezier(.3, 1.5, .5, 1);
  --pj-shadow: drop-shadow(0 22px 28px rgba(0,0,0,.55)) drop-shadow(0 2px 4px rgba(0,0,0,.4)); --pj-scrim: rgba(8,9,13,.6);
  font-family: var(--font-nav, 'Urbanist', sans-serif); color: var(--text, #e8e8f0); -webkit-font-smoothing: antialiased; }
[data-theme='light'] .pj-root, .pj-root[data-theme='light'] {
  --pj-shadow: drop-shadow(0 20px 26px rgba(21,16,46,.16)) drop-shadow(0 2px 4px rgba(21,16,46,.08)); --pj-scrim: rgba(21,16,46,.28); }

/* Two layers: .pj carries the shadow, .pj-in is the surface, so the surface
   can be clipped while it unfolds without clipping its own shadow. */
.pj { position: fixed; z-index: 10000; filter: var(--pj-shadow); visibility: hidden; opacity: 0; transition: opacity .16s ease-in, visibility 0s .2s; }
/* A bridge across the gap under the wordmark, exactly as tall as the gap and
   only as wide as the wordmark: any taller and it sits on the wordmark's lower
   edge and swallows the click that should go Home; any wider and it covers
   the header's own nav. */
.pj::before { content: ""; position: absolute; left: 0; width: var(--pj-bw, 80px); top: calc(-1 * var(--pj-gap, 8px)); height: var(--pj-gap, 8px); }
.pj.is-open { visibility: visible; opacity: 1; transition: opacity .12s, visibility 0s; }
.pj-in { position: relative; background: var(--bg-panel, #1e2028); border: 1px solid var(--border, #2e3040); border-radius: 14px; padding: 10px; overflow: auto; overscroll-behavior: contain;
  /* closed: folded up to the size of the wordmark it came from */
  clip-path: inset(0 calc(100% - var(--pj-bw, 80px)) calc(100% - 6px) 0 round 10px); transform: translateY(-4px);
  transition: clip-path .2s ease-in, transform .2s ease-in; }
.pj.is-open .pj-in { clip-path: inset(0 0 0 0 round 14px); transform: none; transition: clip-path .46s var(--pj-spring), transform .46s var(--pj-spring); }

.pj-cols { position: relative; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px 8px; }
@media (max-width: 960px) { .pj-cols { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.pj-h { font-size: 10.5px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: var(--text-muted, #6b6d82); padding: 6px 10px; opacity: 0; transition: opacity .2s; }
.pj.is-open .pj-h { opacity: 1; transition: opacity .3s calc(60ms + var(--c) * 45ms); }

/* rows land column by column, each a beat after the one above */
.pj-item { position: relative; z-index: 1; display: flex; align-items: center; gap: 10px; min-height: 38px; padding: 0 10px; border-radius: 9px; font-size: 13.5px; font-weight: 500; color: var(--text-dim, #9394a8); text-decoration: none; -webkit-tap-highlight-color: transparent;
  opacity: 0; transform: translateY(10px) scale(.98); filter: blur(3px); transition: opacity .1s, transform .1s, filter .1s, color .14s; }
.pj.is-open .pj-item { opacity: 1; transform: none; filter: none;
  --d: calc(70ms + var(--c) * 45ms + var(--r) * 24ms);
  transition: opacity .32s var(--d), transform .5s var(--pj-spring) var(--d), filter .32s var(--d), color .14s; }
.pj-item svg { flex-shrink: 0; opacity: .8; transition: transform .3s var(--pj-snap), color .14s, opacity .14s; }
.pj-lab { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: transform .25s var(--pj-spring); }
.pj-item:hover, .pj-item:focus-visible { color: var(--text, #e8e8f0); }
.pj-item:hover svg, .pj-item:focus-visible svg { opacity: 1; color: var(--accent, #c8963e); transform: scale(1.14); }
.pj-item:hover .pj-lab { transform: translateX(2px); }
.pj-item[aria-current='page'] { color: var(--accent, #c8963e); font-weight: 600; background: color-mix(in srgb, var(--accent, #c8963e) 9%, transparent); }
.pj-item[aria-current='page']::after { content: "here"; font-size: 10px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; opacity: .8; }
.pj-item[aria-current='page'] .pj-keys { display: none; }
@keyframes pj-picked { 0% { transform: scale(1) } 40% { transform: scale(.96); background: color-mix(in srgb, var(--accent, #c8963e) 22%, transparent) } 100% { transform: scale(1); background: color-mix(in srgb, var(--accent, #c8963e) 14%, transparent) } }
.pj.is-open .pj-item.is-picked { animation: pj-picked .2s var(--pj-snap) forwards; color: var(--accent, #c8963e); }
.pj-item:focus-visible, .pj-foot a:focus-visible, .pj-foot button:focus-visible { outline: 2px solid var(--accent, #c8963e); outline-offset: -2px; }

/* one highlight that glides from row to row, instead of each row lighting up */
.pj-glide { position: absolute; z-index: 0; left: 0; top: 0; border-radius: 9px; background: var(--bg-input, #252731); box-shadow: inset 0 1px 0 var(--hi, rgba(255,255,255,.07)); opacity: 0; pointer-events: none;
  transition: transform .26s var(--pj-spring), width .26s var(--pj-spring), height .26s var(--pj-spring), opacity .16s; }
.pj-glide.is-on { opacity: 1; }
.pj-glide.is-cut { transition: opacity .16s; }

.pj-keys { display: inline-flex; gap: 3px; flex-shrink: 0; opacity: 0; transform: translateX(4px); transition: opacity .14s, transform .2s var(--pj-spring); }
.pj-item:hover .pj-keys, .pj-item:focus-visible .pj-keys, .pj-keys.is-shown { opacity: 1; transform: none; }
.pj-keys kbd { font-family: inherit; font-size: 10.5px; font-weight: 600; min-width: 18px; padding: 1px 5px; text-align: center; line-height: 16px; border: 1px solid var(--border, #2e3040); border-bottom-width: 2px; border-radius: 4px; background: var(--bg-input, #252731); color: var(--text-dim, #9394a8); }

/* the divider is a heartbeat: it draws itself, then one bright beat runs along it */
.pj-ecg { display: block; width: 100%; height: 16px; margin-top: 6px; overflow: visible; }
.pj-ecg path { fill: none; stroke: var(--accent, #c8963e); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
.pj-ecg .pj-rail { opacity: .32; stroke-dasharray: 100; stroke-dashoffset: 100; }
.pj-ecg .pj-beat { stroke-width: 1.8; stroke-dasharray: 9 91; stroke-dashoffset: 9; opacity: 0; }
.pj.is-open .pj-ecg .pj-rail { stroke-dashoffset: 0; transition: stroke-dashoffset .7s var(--pj-spring) .12s; }
@keyframes pj-beat { 0% { stroke-dashoffset: 9; opacity: 1 } 85% { opacity: 1 } 100% { stroke-dashoffset: -91; opacity: 0 } }
.pj.is-open .pj-ecg .pj-beat { animation: pj-beat 1.1s cubic-bezier(.4, 0, .2, 1) .3s both; }

.pj-foot { display: flex; align-items: center; gap: 4px; padding: 2px 4px 0; opacity: 0; transition: opacity .15s; }
.pj.is-open .pj-foot { opacity: 1; transition: opacity .4s .34s; }
.pj-foot a, .pj-foot button { display: inline-flex; align-items: center; gap: 7px; background: none; border: 0; color: var(--text-muted, #6b6d82); font-family: inherit; font-size: 12px; font-weight: 600; cursor: pointer; padding: 6px 8px; border-radius: 6px; text-decoration: none; transition: color .14s, background .14s; }
.pj-foot a:hover, .pj-foot button:hover { color: var(--accent, #c8963e); background: var(--bg-input, #252731); }
.pj-foot a[aria-current='page'] { color: var(--accent, #c8963e); }
.pj-sp { flex: 1; }
.pj-grab { display: none; }
.pj-scrim { display: none; }

/* phone: the same list, as a sheet from the bottom */
@media (max-width: 640px) {
  .pj-scrim { display: block; position: fixed; inset: 0; z-index: 10000; background: var(--pj-scrim); opacity: 0; visibility: hidden; transition: opacity .2s, visibility 0s .2s; }
  .pj-scrim.is-open { opacity: 1; visibility: visible; transition: opacity .25s, visibility 0s; }
  .pj { left: 0 !important; right: 0; top: auto !important; bottom: 0; width: auto !important; opacity: 1; filter: none; transform: translateY(102%); transition: transform .24s ease-in, visibility 0s .24s; }
  .pj.is-open { transform: none; transition: transform .5s var(--pj-spring), visibility 0s; }
  .pj::before { display: none; }
  .pj-in, .pj.is-open .pj-in { clip-path: none; transform: none; border-radius: 18px 18px 0 0; border-width: 1px 0 0; padding: 6px 10px calc(16px + env(safe-area-inset-bottom)); max-height: 84vh !important; }
  .pj-item { min-height: 42px; font-size: 14px; gap: 8px; padding: 0 8px; }
  .pj-item:active { background: var(--bg-input, #252731); }
  /* two columns on a phone leave no room for a "here" tag beside the longest
     label; the gold row already says it */
  .pj-item[aria-current='page'] { font-weight: 500; }
  .pj-item[aria-current='page']::after { display: none; }
  .pj-keys, .pj-glide { display: none; }
  .pj-grab { display: block; width: 38px; height: 4px; border-radius: 4px; background: var(--border-dash, #3a3d52); margin: 6px auto; }
}
@media (max-width: 380px) { .pj-item { font-size: 13px; gap: 7px; padding: 0 6px; } .pj-cols { gap: 4px; } }

@media (prefers-reduced-motion: reduce) {
  .pj, .pj *, .pj-scrim, .pj-word, .pj-word::after, .pj-caret svg { transition-duration: .01s !important; transition-delay: 0s !important; animation: none !important; }
  .pj-ecg .pj-beat { opacity: 0 !important; }
}
@media print { .pj, .pj-scrim, .pj-caret { display: none !important; } }
`

function Icon({ name, size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICON[name]}
    </svg>
  )
}

function Keys({ chord, shown }) {
  if (!chord) return null
  return (
    <span className={`pj-keys${shown ? ' is-shown' : ''}`} aria-label={`shortcut ${chord}`}>
      {chord.split(' ').map((k, i) => <kbd key={i}>{k}</kbd>)}
    </span>
  )
}

// Where the panel goes, read off the wordmark at the moment it is asked for.
function measure(mark) {
  const r = mark.getBoundingClientRect()
  const vw = window.innerWidth
  const width = Math.min(920, vw - 16)
  const left = Math.max(8, Math.min(r.left - 12, vw - width - 8))
  // Hang from the bar the wordmark sits in when there is one, so the panel
  // meets the bar's bottom edge instead of floating at an arbitrary height.
  const bar = mark.closest('header')?.getBoundingClientRect()
  const top = bar && bar.bottom > r.bottom && bar.bottom - r.bottom < 40 ? bar.bottom - 5 : r.bottom + 9
  return {
    left, top, width, vw,
    gap: Math.max(0, top - r.bottom),
    bridge: Math.max(48, r.right - left + 10),
    maxH: Math.max(200, window.innerHeight - top - 12),
    // a page pinned to one theme (FixedTheme) keeps its panel in that theme
    theme: mark.closest('[data-theme]')?.getAttribute('data-theme') || undefined,
  }
}

export function PulseMark({ fontSize = 15, quiet = false, markStyle }) {
  const { session } = useAuth()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const phone = useIsMobile()
  const home = usePulseHome()
  const enabled = !!session
  const admin = isAdmin(session?.user?.email)

  const [box, setBox] = useState(null)          // null until first asked for; the panel is not in the DOM before that
  const [openAt, setOpenAt] = useState(null)    // open only for the route it was opened on, so any navigation closes it
  const [picked, setPicked] = useState(null)
  const open = enabled && openAt === pathname

  const markRef = useRef(null)
  const wrapRef = useRef(null)
  const panelRef = useRef(null)
  const colsRef = useRef(null)
  const glideRef = useRef(null)
  const t = useRef({ open: 0, close: 0, pick: 0, raf: 0, focus: 0 })
  const muted = useRef(false)                   // after a click, stay shut until the cursor has left and come back
  const pathRef = useRef(pathname)
  useEffect(() => { pathRef.current = pathname }, [pathname])

  const hide = useCallback(() => {
    const x = t.current
    clearTimeout(x.open); clearTimeout(x.close); cancelAnimationFrame(x.raf)
    glideRef.current?.classList.remove('is-on')
    setOpenAt(null)
  }, [])

  const show = useCallback(() => {
    const x = t.current
    clearTimeout(x.close); clearTimeout(x.open)
    if (!markRef.current) return
    setBox(measure(markRef.current))
    // Two frames: the panel has to be painted folded before it can unfold.
    cancelAnimationFrame(x.raf)
    x.raf = requestAnimationFrame(() => { x.raf = requestAnimationFrame(() => setOpenAt(pathRef.current)) })
  }, [])

  useEffect(() => {
    const x = t.current
    return () => { clearTimeout(x.open); clearTimeout(x.close); clearTimeout(x.pick); clearTimeout(x.focus); cancelAnimationFrame(x.raf) }
  }, [])

  // While open: Esc and arrows, and anything that should shut it — a tap or
  // focus elsewhere, the page scrolling under it, the window changing size.
  useEffect(() => {
    if (!open) return
    const inside = n => !!n && (wrapRef.current?.contains(n) || panelRef.current?.contains(n))
    const rows = () => [...(panelRef.current?.querySelectorAll('a, button') ?? [])]
    const onKey = e => {
      if (e.key === 'Escape') { e.stopPropagation(); hide(); markRef.current?.focus(); return }
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
      const list = rows(), at = list.indexOf(document.activeElement)
      if (!step || at < 0) return
      e.preventDefault()
      if (at + step < 0) { markRef.current?.focus(); glideRef.current?.classList.remove('is-on'); return }
      list[Math.min(list.length - 1, at + step)].focus()
    }
    const onDown = e => { if (!inside(e.target)) hide() }
    const onFocus = e => { if (!inside(e.target)) hide() }
    const onScroll = e => { if (!panelRef.current?.contains(e.target)) hide() }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('focusin', onFocus)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('focusin', onFocus)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', hide)
    }
  }, [open, hide])

  // Hover: the wordmark and the panel are one zone, with a grace period to
  // cross between them.
  const enter = e => {
    if (!enabled || e.pointerType !== 'mouse' || phone) return
    const x = t.current
    clearTimeout(x.close)
    if (open || muted.current) return
    clearTimeout(x.open)
    x.open = setTimeout(show, OPEN_MS)
  }
  const leave = (e, fromMark) => {
    if (!enabled || e.pointerType !== 'mouse' || phone) return
    const x = t.current
    clearTimeout(x.open); clearTimeout(x.close)
    x.close = setTimeout(hide, CLOSE_MS)
    if (fromMark) muted.current = false
  }

  function glideTo(row) {
    const g = glideRef.current, cols = colsRef.current
    if (!g || !cols) return
    if (!row) { g.classList.remove('is-on'); return }
    const a = row.getBoundingClientRect(), b = cols.getBoundingClientRect()
    const fresh = !g.classList.contains('is-on')
    g.classList.toggle('is-cut', fresh)         // first appearance fades in place rather than flying in from the corner
    g.style.transform = `translate(${a.left - b.left}px, ${a.top - b.top}px)`
    g.style.width = `${a.width}px`; g.style.height = `${a.height}px`
    if (fresh) void g.offsetWidth
    g.classList.remove('is-cut'); g.classList.add('is-on')
  }

  // The wordmark itself is still Home.
  function goHome() {
    hide(); muted.current = true
    home.go()
  }

  // Picking a page: the row answers, the panel folds away, the page lands.
  function pick(e, path) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return    // a new tab is the browser's business
    e.preventDefault()
    muted.current = true
    setPicked(path)
    t.current.pick = setTimeout(() => {
      setPicked(null); hide()
      if (pathRef.current !== path) navigate(path)
    }, reducedMotion() ? 0 : PICK_MS)
  }

  function onMarkKey(e) {
    if (!enabled || e.key !== 'ArrowDown') return
    e.preventDefault()
    show()
    t.current.focus = setTimeout(() => panelRef.current?.querySelector('a')?.focus(), 90)
  }

  const here = herePath(pathname)
  const groups = GROUPS.map(g => ({ ...g, items: g.items.filter(i => !i.admin || admin) }))
  const ecgW = box ? Math.max(120, (phone ? box.vw : box.width) - 22) : 0

  return (
    <>
      <style>{PULSE_POP_CSS}{CSS}</style>
      <span ref={wrapRef} className={`pj-wrap${open ? ' is-open' : ''}`}
        onPointerEnter={enter} onPointerLeave={e => leave(e, true)}>
        <button ref={markRef} type="button" onClick={goHome} onKeyDown={onMarkKey}
          className={`pj-mark${quiet ? ' is-quiet' : ''}${enabled ? ' has-jump' : ''}`}
          aria-label={enabled ? 'Pulse — go to Home. Hover, or press Down, for all pages' : 'Pulse — go to Home'}
          aria-haspopup={enabled ? 'true' : undefined} aria-expanded={enabled ? open : undefined}
          style={{ padding: 0, ...markStyle }}>
          <span className="pj-word">
            <span key={home.pop} className={`pulse-title${home.pop ? ' pulse-pop' : ''}`} style={{ fontSize, lineHeight: 1 }}>pulse</span>
          </span>
        </button>
        {enabled && (
          <button type="button" className="pj-caret" aria-label="All pages" aria-expanded={open}
            onClick={() => (open ? hide() : show())}>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        )}
      </span>

      {enabled && box && createPortal(
        <div className="pj-root" data-theme={box.theme}>
          <div className={`pj-scrim${open ? ' is-open' : ''}`} onClick={hide} />
          <nav ref={panelRef} aria-label="Jump to a page" className={`pj${open ? ' is-open' : ''}`}
            style={{ left: box.left, top: box.top, width: box.width, '--pj-gap': `${box.gap}px`, '--pj-bw': `${box.bridge}px` }}
            onPointerEnter={enter}
            onPointerLeave={e => { leave(e, false); glideTo(null) }}
            onPointerOver={e => { const row = e.target.closest?.('.pj-item'); if (row) glideTo(row) }}
            onFocus={e => { const row = e.target.closest?.('.pj-item'); glideTo(row?.matches(':focus-visible') ? row : null) }}>
            <div className="pj-in" style={{ maxHeight: box.maxH }}>
              <div className="pj-grab" />
              <div className="pj-cols" ref={colsRef}>
                <div className="pj-glide" ref={glideRef} />
                {groups.map((g, c) => (
                  <div key={g.name}>
                    <div className="pj-h" style={{ '--c': c }}>{g.name}</div>
                    {g.items.map((i, r) => (
                      <a key={i.path} href={i.path} tabIndex={open ? 0 : -1}
                        className={`pj-item${picked === i.path ? ' is-picked' : ''}`}
                        style={{ '--c': c, '--r': r }}
                        aria-current={here === i.path ? 'page' : undefined}
                        onClick={e => pick(e, i.path)}>
                        <Icon name={i.icon} />
                        <span className="pj-lab">{i.label}</span>
                        <Keys chord={i.chord} />
                      </a>
                    ))}
                  </div>
                ))}
              </div>
              {/* drawn to the panel's real width, so the blip keeps its shape */}
              <svg className="pj-ecg" viewBox={`0 0 ${ecgW} 16`} aria-hidden="true">
                {['pj-rail', 'pj-beat'].map(cls => (
                  <path key={cls} className={cls} pathLength="100" d={`M4 8 H30 l4 -6 l5 12 l4 -9 l3 3 H${ecgW - 4}`} />
                ))}
              </svg>
              <div className="pj-foot">
                {SETTINGS.map(s => (
                  <a key={s.path} href={s.path} tabIndex={open ? 0 : -1} aria-current={here === s.path ? 'page' : undefined} onClick={e => pick(e, s.path)}>{s.label}</a>
                ))}
                <span className="pj-sp" />
                <button type="button" tabIndex={open ? 0 : -1} onClick={() => { hide(); openCommand() }}>
                  <Icon name="inspect" size={13} /> Search anything <Keys chord={`${IS_MAC ? '⌘' : 'Ctrl'} K`} shown />
                </button>
              </div>
            </div>
          </nav>
        </div>,
        document.body,
      )}
    </>
  )
}
