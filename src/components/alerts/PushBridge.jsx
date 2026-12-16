import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import { syncPush } from '../../utils/staffPush'

// Mounted once for signed-in staff (App.jsx · StaffGlobals).
//  · re-registers this device's push subscription against whoever is signed
//    in (silent; only if this browser already said yes)
//  · a tapped notification on an open Pulse window arrives here from the
//    service worker as { type: 'pulse:open', url } → go there without a reload
export default function PushBridge() {
  const { session } = useAuth()
  const navigate = useNavigate()
  const email = session?.user?.email

  useEffect(() => { if (email) syncPush() }, [email])

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const onMsg = (e) => {
      const d = e.data
      if (!d || d.type !== 'pulse:open' || typeof d.url !== 'string' || !d.url.startsWith('/')) return
      if (d.url.includes('.html')) window.location.assign(d.url)
      else navigate(d.url)
    }
    navigator.serviceWorker.addEventListener('message', onMsg)
    return () => navigator.serviceWorker.removeEventListener('message', onMsg)
  }, [navigate])

  return null
}
