import { STATUS, priorityOf, dueInfo } from '../../utils/meetings'
import { MONO } from './kit'
import { Pill } from './ui'

// One task in a list. The whole row opens it.
export default function TaskRow({ t, nameOf, onOpen, compact }) {
  const st = STATUS[t.status]
  const due = dueInfo(t)
  const pr = priorityOf(t.priority)
  const closed = t.status === 'done' || t.status === 'cancelled'
  return (
    <button type="button" onClick={() => onOpen(t.id)}
      style={{ display: 'flex', gap: 10, alignItems: 'flex-start', width: '100%', textAlign: 'left', padding: compact ? '9px 12px' : '12px 14px', background: 'none', border: 'none',
               borderBottom: '1px solid var(--border, #2e3040)', color: 'var(--text, #e8e8f0)', cursor: 'pointer', fontFamily: 'inherit', WebkitTapHighlightColor: 'transparent' }}>
      <span aria-hidden="true" title={`${pr.label} priority`} style={{ width: 8, height: 8, borderRadius: 4, marginTop: 6, flexShrink: 0, background: t.priority === 'high' || t.priority === 'urgent' ? pr.tone : 'transparent', border: `1.5px solid ${pr.tone}` }} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 13.5, lineHeight: 1.4, fontWeight: 500, wordBreak: 'break-word', textDecoration: closed ? 'line-through' : 'none', opacity: closed ? 0.6 : 1 }}>{t.title}</span>
        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 4, fontFamily: MONO, fontSize: 11, color: 'var(--text-muted, #6b6d82)' }}>
          <span>T-{t.ref}</span>
          {t.kind !== 'task' && <span>{t.kind}</span>}
          {t.pid && <span style={{ color: 'var(--accent, #c8963e)' }}>PID {t.pid}</span>}
          <span style={{ color: 'var(--text-dim, #9394a8)' }}>{nameOf(t.assigned_to)}{t.requested_by !== t.assigned_to ? ` ← ${nameOf(t.requested_by)}` : ''}</span>
          {due && <span style={{ color: due.tone, fontWeight: 700 }}>{due.text}</span>}
          {t.status === 'blocked' && t.blocked_reason && <span style={{ color: 'var(--red, #b0645b)' }}>{t.blocked_reason}</span>}
        </span>
      </span>
      {t.status !== 'open' && <Pill tone={st.tone} solid={t.status === 'blocked'}>{st.label}</Pill>}
    </button>
  )
}
