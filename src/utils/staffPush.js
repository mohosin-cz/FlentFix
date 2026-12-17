// Phone + desktop notifications for Pulse staff (Web Push).
//
// Where it works:
//   Android Chrome         in the browser or installed
//   Desktop Chrome / Edge / Firefox / Safari (macOS 13+)
//   iPhone / iPad          only once Pulse is added to the Home Screen (iOS 16.4+)
// Each device is switched on by its person, from a tap; nobody can do it for them.
//
// Server side: supabase/migrations/pulse_push.sql + functions/staff-push.
// Every row in the bell is pushed, unless its type is switched off or it is
// quiet hours (then it waits until they end).

import { supabase } from '../lib/supabase'
import { isStandalone, platform } from './attendPwa'
import { VAPID_PUBLIC_KEY } from './attendPush'   // one VAPID pair for the whole site

// Keep in step with notification_category() in pulse_push.sql.
export const CATEGORIES = [
  { key: 'estimates',   label: 'Estimates & landlords', hint: 'Landlord approved, asked a question or commented · estimate decided · estimate not opened' },
  { key: 'setups',      label: 'Setups & handovers',    hint: 'Setup or handover tomorrow · dates set or moved (incl. from Stage) · QC, handover, Wi-Fi/RO/pest steps' },
  { key: 'work',        label: 'Work orders & vendors', hint: 'Vendor marked done · item sent back twice · vendor due tomorrow · leave requests · expense claims and budgets running out' },
  { key: 'properties',  label: 'Properties',            hint: 'Assigned to you · journey steps · new PIDs in the Holy Grail · PIDs made without an inspection' },
  { key: 'meetings',    label: 'Meetings',              hint: 'A meeting today · starting in 15 minutes · scheduled, moved or cancelled' },
  { key: 'tasks',       label: 'Tasks & requests',      hint: 'Given to you · due soon · overdue · blocked · done · comments' },
  { key: 'utilities',   label: 'Utilities',             hint: 'A utility added, changed or removed in Pulse' },
  { key: 'exploratory', label: 'Exploratory visits',    hint: 'New, assigned, tomorrow, logged' },
]

// Set when someone switches this device off. Permission stays granted in the
// browser, so without it the silent re-sync would switch it back on.
const OFF_KEY = 'pulse_push_off'
const setOff = (v) => { try { v ? localStorage.setItem(OFF_KEY, '1') : localStorage.removeItem(OFF_KEY) } catch { /* private window */ } }
const isOff = () => { try { return localStorage.getItem(OFF_KEY) === '1' } catch { return false } }

function keyBytes(b64url) {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4)
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, c => c.charCodeAt(0))
}

async function appRegistration() {
  if (!('serviceWorker' in navigator)) return null
  const reg = await navigator.serviceWorker.getRegistration('/')
  // the portal's worker (scope /attend) is not ours
  return reg && new URL(reg.scope).pathname === '/' ? reg : null
}

// A name for this device in the list ("iPhone", "Mac · Chrome", …)
export function deviceLabel(ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device'
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : ''
  if (os === 'iPhone' || os === 'iPad') return isStandalone() ? `${os} · Pulse app` : os
  return br ? `${os} · ${br}` : os
}

// 'unsupported' | 'needs-install' | 'denied' | 'no-worker' | 'off' | 'on'
export async function pushState() {
  if (typeof window === 'undefined') return 'unsupported'
  const hasApi = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  if (!hasApi) return platform() === 'ios' && !isStandalone() ? 'needs-install' : 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  const reg = await appRegistration()
  if (!reg) return 'no-worker'   // dev builds never register the worker
  const sub = await reg.pushManager.getSubscription()
  return sub && Notification.permission === 'granted' && !isOff() ? 'on' : 'off'
}

async function save(sub) {
  const j = sub.toJSON()
  const { error } = await supabase.rpc('staff_push_subscribe', {
    p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth,
    p_ua: navigator.userAgent, p_label: deviceLabel(),
  })
  if (error) throw new Error(error.message)
}

// Must run from a tap — browsers only prompt for a user gesture.
export async function turnOnPush({ test = true } = {}) {
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off'
  const reg = await navigator.serviceWorker.ready
  let sub = await reg.pushManager.getSubscription()
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) })
  await save(sub)
  setOff(false)
  if (test) await sendTest()
  return 'on'
}

export async function turnOffPush() {
  setOff(true)
  const reg = await appRegistration()
  const sub = reg && await reg.pushManager.getSubscription()
  if (!sub) return 'off'
  await supabase.rpc('staff_push_unsubscribe', { p_endpoint: sub.endpoint })
  await sub.unsubscribe()
  return 'off'
}

export async function currentEndpoint() {
  try {
    const reg = await appRegistration()
    const sub = reg && await reg.pushManager.getSubscription()
    return sub ? sub.endpoint : null
  } catch { return null }
}

export async function sendTest() {
  const { data, error } = await supabase.rpc('staff_push_test')
  if (error) throw new Error(error.message)
  return data   // devices it went to
}

// On every app open, signed in: if this device already said yes, make sure
// the server has it against whoever is signed in now. Covers a rotated
// endpoint, a different person on the same browser, and a row removed after
// failures. Silent — never prompts.
export async function syncPush() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return
    if (Notification.permission !== 'granted' || isOff()) return
    const reg = await appRegistration()
    if (!reg) return
    let sub = await reg.pushManager.getSubscription()
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) })
    await save(sub)
  } catch { /* best effort */ }
}

// The bell's nudge: hidden for a week once dismissed.
const NUDGE_KEY = 'pulse_push_nudge_hidden_until'
export const nudgeHidden = () => { try { return Date.now() < (+localStorage.getItem(NUDGE_KEY) || 0) } catch { return false } }
export const hideNudge = () => { try { localStorage.setItem(NUDGE_KEY, String(Date.now() + 7 * 864e5)) } catch { /* noop */ } }

// What push_result means, in words
export function resultText(r, pushAfter) {
  if (!r) return pushAfter ? 'Waiting to send' : 'Sending…'
  if (r.startsWith('sent')) return r.replace(/^sent (\d+)\/(\d+)/, (_, a, b) => `Sent to ${a} of ${b} device${b === '1' ? '' : 's'}`).replace('· 1 push for', '· grouped with')
  if (r === 'held for quiet hours') return 'Held for quiet hours'
  if (r === 'no device') return 'Not sent — no device switched on'
  if (r === 'type off') return 'Not sent — type switched off'
  if (r === 'seen in app') return 'Not sent — you saw it in Pulse first'
  if (r === 'too old') return 'Not sent — too old'
  if (r === 'device gone') return 'Not sent — device no longer registered'
  return `Retrying — ${r}`
}
