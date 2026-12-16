import { useEffect } from 'react'
import { MONO, SANS, btn } from './kit'

// Small shared components for the Meetings pages.

export function Chip({ on, onClick, children, tone, title }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={!!on} title={title}
      style={{ minHeight: 32, padding: '0 11px', borderRadius: 16, cursor: 'pointer', fontFamily: MONO, fontSize: 11.5, fontWeight: on ? 700 : 500, whiteSpace: 'nowrap',
               border: `1px solid ${on ? (tone || 'var(--accent, #c8963e)') : 'var(--border, #2e3040)'}`,
               background: on ? 'rgba(200,150,62,0.10)' : 'transparent', color: on ? (tone || 'var(--accent, #c8963e)') : 'var(--text-dim, #9394a8)', WebkitTapHighlightColor: 'transparent' }}>
      {children}
    </button>
  )
}

export function Pill({ tone = 'var(--text-dim, #9394a8)', children, solid }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', height: 20, padding: '0 8px', borderRadius: 10, fontFamily: MONO, fontSize: 10.5, fontWeight: 700, whiteSpace: 'nowrap',
                   color: solid ? '#16171f' : tone, background: solid ? tone : 'transparent', border: `1px solid ${tone}` }}>
      {children}
    </span>
  )
}

export function Empty({ title, children }) {
  return (
    <div style={{ padding: '30px 18px', textAlign: 'center' }}>
      <div style={{ fontSize: 14, fontWeight: 500 }}>{title}</div>
      {children && <div style={{ fontSize: 12.5, color: 'var(--text-dim, #9394a8)', marginTop: 6, lineHeight: 1.5 }}>{children}</div>}
    </div>
  )
}

export function ErrorNote({ children }) {
  if (!children) return null
  return <div role="alert" style={{ margin: '10px 0', padding: '10px 12px', borderRadius: 9, border: '1px solid rgba(176,100,91,0.35)', background: 'rgba(176,100,91,0.10)', color: 'var(--red, #b0645b)', fontSize: 12.5, lineHeight: 1.5 }}>{children}</div>
}

// Centered on desktop, a bottom sheet on phones. Above the floating nav (z 9999).
const MODAL_CSS = `
.mt-overlay { position: fixed; inset: 0; z-index: 10001; background: rgba(0,0,0,0.55); display: flex; justify-content: center; align-items: flex-start; padding: min(7vh, 56px) 20px 20px; overflow-y: auto; }
.mt-modal { width: 100%; background: var(--bg-panel, #1e2028); color: var(--text, #e8e8f0); border: 1px solid var(--border, #2e3040); border-radius: 14px; box-shadow: 0 16px 48px rgba(0,0,0,0.4); }
@media (max-width: 640px) {
  .mt-overlay { padding: 0; align-items: flex-end; }
  .mt-modal { max-width: none !important; border-radius: 16px 16px 0 0; max-height: 92svh; overflow-y: auto; padding-bottom: env(safe-area-inset-bottom, 0px); }
}`
export function Modal({ title, onClose, children, width = 560, footer }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [onClose])
  return (
    <div className="mt-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <style>{MODAL_CSS}</style>
      <div className="mt-modal" role="dialog" aria-modal="true" aria-label={title} style={{ maxWidth: width, fontFamily: SANS }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px 12px 18px', borderBottom: '1px solid var(--border, #2e3040)', position: 'sticky', top: 0, background: 'var(--bg-panel, #1e2028)', borderRadius: '14px 14px 0 0', zIndex: 1 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600, flex: 1, minWidth: 0 }}>{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" style={{ ...btn('ghost', true), fontSize: 18, minWidth: 36 }}>×</button>
        </div>
        <div style={{ padding: '4px 18px 18px' }}>{children}</div>
        {footer && <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap', padding: '12px 18px', borderTop: '1px solid var(--border, #2e3040)', position: 'sticky', bottom: 0, background: 'var(--bg-panel, #1e2028)', borderRadius: '0 0 14px 14px' }}>{footer}</div>}
      </div>
    </div>
  )
}

export function PeoplePicker({ team, value, onChange }) {
  const set = new Set(value)
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {team.map(p => (
        <Chip key={p.email} on={set.has(p.email)} onClick={() => {
          const s = new Set(set); s.has(p.email) ? s.delete(p.email) : s.add(p.email); onChange([...s])
        }}>{p.name.split(' ')[0]}</Chip>
      ))}
      {team.length > 1 && (
        <button type="button" onClick={() => onChange(set.size === team.length ? [] : team.map(p => p.email))} style={{ ...btn('ghost', true) }}>
          {set.size === team.length ? 'Clear' : 'Everyone'}
        </button>
      )}
    </div>
  )
}
