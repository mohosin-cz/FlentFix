import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'

// Shown on a property created from the Properties page's + button — a PID made
// before its inspection (property_create_no_inspection.sql). It says who made
// it, when and why, until an inspection exists for the PID; then it goes away.

const MONO = 'var(--font-mono, monospace)'

export default function NoInspectionBanner({ pid }) {
  const [p, setP] = useState(null)
  useEffect(() => {
    let alive = true
    Promise.all([
      supabase.from('properties').select('no_inspection_reason, no_inspection_by, no_inspection_at').eq('pid', pid).maybeSingle(),
      supabase.from('inspections').select('id', { count: 'exact', head: true }).eq('pid', pid),
    ]).then(([prop, insp]) => {
      if (alive && prop.data?.no_inspection_reason && !(insp.count > 0)) setP(prop.data)
    })
    return () => { alive = false }
  }, [pid])
  if (!p) return null
  const who = (p.no_inspection_by || '').split('@')[0]
  const when = p.no_inspection_at ? new Date(p.no_inspection_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
  return (
    <div role="note" style={{ display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap', padding: '12px 24px', background: 'rgba(200,150,62,0.08)', borderBottom: '1px solid rgba(200,150,62,0.3)' }}>
      <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--accent, #c8963e)' }}>NO INSPECTION</span>
      <span style={{ flex: '1 1 300px', fontSize: 13.5, lineHeight: 1.5 }}>
        Created without an inspection{who ? ` by ${who[0].toUpperCase() + who.slice(1)}` : ''}{when ? ` on ${when}` : ''}: “{p.no_inspection_reason}”
      </span>
    </div>
  )
}
