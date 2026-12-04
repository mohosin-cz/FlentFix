import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'

// The billboard's data and its clock. Rows come from properties_billboard()
// and refresh every minute and whenever the tab comes back into view; `now`
// ticks every 30s so countdowns and the live window move on their own.
export function useBillboard() {
  const [state, setState] = useState({ rows: [], loading: true, error: null })
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    let alive = true
    const load = () => supabase.rpc('properties_billboard').then(({ data, error }) => {
      if (!alive) return
      setState(s => error ? { ...s, loading: false, error: error.message } : { rows: Array.isArray(data) ? data : [], loading: false, error: null })
    })
    load()
    const poll = setInterval(load, 60e3)
    const tick = setInterval(() => setNow(Date.now()), 30e3)
    const onVis = () => { if (document.visibilityState === 'visible') { setNow(Date.now()); load() } }
    document.addEventListener('visibilitychange', onVis)
    return () => { alive = false; clearInterval(poll); clearInterval(tick); document.removeEventListener('visibilitychange', onVis) }
  }, [])

  return { ...state, now }
}
