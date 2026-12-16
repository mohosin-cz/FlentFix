import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'

// Styles and the team list shared by the Meetings pages (components are in ui.jsx).

export const MONO = 'var(--font-mono, monospace)'
export const SANS = 'var(--font-sans, Poppins, sans-serif)'

export const card = { background: 'var(--bg-panel, #1e2028)', border: '1px solid var(--border, #2e3040)', borderRadius: 12 }
export const input = {
  width: '100%', minHeight: 42, padding: '9px 12px', borderRadius: 9, border: '1px solid var(--border, #2e3040)',
  background: 'var(--bg-input, #252731)', color: 'var(--text, #e8e8f0)', fontFamily: SANS, fontSize: 14, boxSizing: 'border-box', outline: 'none',
}
export const label = { display: 'block', fontFamily: MONO, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted, #6b6d82)', margin: '14px 0 6px' }

export const btn = (variant = 'plain', small = false) => ({
  minHeight: small ? 32 : 40, padding: small ? '0 10px' : '0 14px', borderRadius: small ? 7 : 9, cursor: 'pointer',
  fontFamily: MONO, fontSize: small ? 11 : 12, fontWeight: 700, whiteSpace: 'nowrap', WebkitTapHighlightColor: 'transparent',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
  border: variant === 'primary' ? '1px solid var(--accent, #c8963e)' : variant === 'danger' ? '1px solid rgba(176,100,91,0.5)' : variant === 'ghost' ? '1px solid transparent' : '1px solid var(--border, #2e3040)',
  background: variant === 'primary' ? 'var(--accent, #c8963e)' : variant === 'ghost' ? 'transparent' : 'var(--bg-input, #252731)',
  color: variant === 'primary' ? '#16171f' : variant === 'danger' ? 'var(--red, #b0645b)' : variant === 'ghost' ? 'var(--text-dim, #9394a8)' : 'var(--text, #e8e8f0)',
})

// Everyone who can be given a task or invited: approved staff who have not left.
let teamCache = null
export function useTeam() {
  const [team, setTeam] = useState(teamCache || [])
  useEffect(() => {
    if (teamCache) return
    let alive = true
    supabase.from('profiles').select('email, full_name, role, status, left_at, job').eq('status', 'approved').then(({ data }) => {
      const list = (data || [])
        .filter(p => p.email && !p.left_at && p.role !== 'viewer')
        .map(p => ({ email: p.email.toLowerCase(), name: (p.full_name || '').trim() || p.email.split('@')[0], job: p.job }))
        .sort((a, b) => a.name.localeCompare(b.name))
      teamCache = list
      if (alive) setTeam(list)
    })
    return () => { alive = false }
  }, [])
  return team
}
export const makeNameOf = (team) => (email) => {
  if (!email) return '—'
  const p = team.find(t => t.email === String(email).toLowerCase())
  if (p) return p.name.split(' ')[0]
  const local = String(email).split('@')[0].split('.')[0]
  return local.charAt(0).toUpperCase() + local.slice(1)
}

