// Web Push for the vendor portal.
//
// Where it works:
//   Android Chrome  — in the browser or installed.
//   iPhone          — only once the portal is added to the home screen
//                     (iOS 16.4+). Safari in a tab has no PushManager at all.
//   Desktop Chrome/Edge/Firefox — yes.
// Every device asks the vendor once; nobody can switch it on for them.
//
// The device is registered against the vendor through attend_push_subscribe,
// which takes the portal's session token. The server side is
// supabase/migrations/vendor_push.sql + functions/vendor-push.

import { supabase } from '../lib/supabase'
import { isStandalone, platform } from './attendPwa'

// Public half of the VAPID pair — public by design, it identifies us to the
// push services. The private half is the VAPID_PRIVATE_KEY function secret.
export const VAPID_PUBLIC_KEY = 'BIiCM-p-YtBPVRLoVaVzOO8RnXzmbG9GcVXvWDvnYe5-I1Q-BUmEElGOeXwO0CO6q3DSnsYAKhpsZ05OxIoDBXo'

// Set when the vendor switches notifications off on this phone. Permission
// stays granted in the browser, so without this the silent re-sync below
// would quietly switch them back on.
const OFF_KEY = 'flent_push_off'
const setOff = (v) => { try { v ? localStorage.setItem(OFF_KEY, '1') : localStorage.removeItem(OFF_KEY) } catch { /* noop */ } }
const isOff = () => { try { return localStorage.getItem(OFF_KEY) === '1' } catch { return false } }

function keyBytes(b64url) {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4)
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, c => c.charCodeAt(0))
}

// 'unsupported' | 'needs-install' | 'denied' | 'off' | 'on'
// 'off' also covers "allowed, but this device is not registered yet".
export async function pushState() {
  if (typeof window === 'undefined') return 'unsupported'
  const hasApi = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  if (!hasApi) return platform() === 'ios' && !isStandalone() ? 'needs-install' : 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  const reg = await navigator.serviceWorker.getRegistration('/attend')
  if (!reg) return 'unsupported'   // dev builds never register the worker
  const sub = await reg.pushManager.getSubscription()
  return sub && Notification.permission === 'granted' && !isOff() ? 'on' : 'off'
}

async function save(token, sub) {
  const j = sub.toJSON()
  const { error } = await supabase.rpc('attend_push_subscribe', {
    p_token: token, p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth,
    p_ua: navigator.userAgent,
  })
  if (error) throw new Error(error.message)
}

// Must run from a tap — browsers only show the permission prompt for a user gesture.
export async function turnOnPush(token) {
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off'
  const reg = await navigator.serviceWorker.ready
  let sub = await reg.pushManager.getSubscription()
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) })
  await save(token, sub)
  setOff(false)
  // Prove it on their own phone straight away.
  await supabase.rpc('attend_push_test', { p_token: token })
  return 'on'
}

export async function turnOffPush(token) {
  setOff(true)
  const reg = await navigator.serviceWorker.getRegistration('/attend')
  const sub = reg && await reg.pushManager.getSubscription()
  if (!sub) return 'off'
  await supabase.rpc('attend_push_unsubscribe', { p_token: token, p_endpoint: sub.endpoint })
  await sub.unsubscribe()
  return 'off'
}

// On every portal open: if this device already has a subscription, make sure
// the server has it against whoever is signed in now. Covers a push service
// rotating the endpoint, a different vendor signing in on the same phone, and
// a server row removed after failures. Silent — never prompts.
export async function syncPush(token) {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return
    if (Notification.permission !== 'granted' || isOff()) return
    const reg = await navigator.serviceWorker.getRegistration('/attend')
    if (!reg) return
    // Permission already given, so subscribing again never prompts — this is
    // what recovers a subscription the push service dropped or rotated.
    let sub = await reg.pushManager.getSubscription()
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) })
    await save(token, sub)
  } catch { /* best effort */ }
}
