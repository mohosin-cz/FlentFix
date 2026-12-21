import { useState } from 'react'
import { TASK_KINDS, isActive, isOverdue, sortTasks } from '../../utils/meetings'
import { MONO, card, input, btn } from './kit'
import { Chip, Empty } from './ui'
import TaskRow from './TaskRow'

// The task list with its filters: whose (with me / I asked for / everyone),
// state (open / overdue / blocked / done), type, sort and search. The filters
// live in the URL so a link or a notification can land on the right view.
// Used by /tasks and by the Tasks tab in Meetings.
export default function Tasks({ tasks, me, team, nameOf, params, setParams, openTask, onNew }) {
  const scope = params.get('scope') || 'mine'      // mine | asked | all
  const show = params.get('show') || 'active'      // active | blocked | overdue | done
  const who = params.get('who') || ''
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  const [sort, setSort] = useState('due')
  const set = (k, v) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); if (k === 'scope' && v !== 'all') p.delete('who'); setParams(p, { replace: true }) }

  const needle = q.trim().toLowerCase()
  const list = sortTasks(tasks.filter(t => {
    if (scope === 'mine' && t.assigned_to !== me) return false
    if (scope === 'asked' && !(t.requested_by === me && t.assigned_to !== me)) return false
    if (scope === 'all' && who && t.assigned_to !== who) return false
    if (show === 'active' && !isActive(t)) return false
    if (show === 'blocked' && t.status !== 'blocked') return false
    if (show === 'overdue' && !isOverdue(t)) return false
    if (show === 'done' && t.status !== 'done' && t.status !== 'cancelled') return false
    if (kind && t.kind !== kind) return false
    if (needle && !`${t.title} ${t.detail || ''} ${t.pid || ''} t-${t.ref} ${nameOf(t.assigned_to)} ${nameOf(t.requested_by)}`.toLowerCase().includes(needle)) return false
    return true
  }), show === 'done' ? 'newest' : sort)

  const count = (fn) => tasks.filter(fn).length
  const inScope = (t) => scope === 'mine' ? t.assigned_to === me : scope === 'asked' ? (t.requested_by === me && t.assigned_to !== me) : (!who || t.assigned_to === who)
  return (
    <section style={{ ...card, overflow: 'hidden' }}>
      <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border, #2e3040)', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <Chip on={scope === 'mine'} onClick={() => set('scope', 'mine')}>With me · {count(t => t.assigned_to === me && isActive(t))}</Chip>
          <Chip on={scope === 'asked'} onClick={() => set('scope', 'asked')}>I asked for · {count(t => t.requested_by === me && t.assigned_to !== me && isActive(t))}</Chip>
          <Chip on={scope === 'all'} onClick={() => set('scope', 'all')}>Everyone · {count(isActive)}</Chip>
          {scope === 'all' && (
            <select aria-label="Person" style={{ ...input, width: 'auto', minHeight: 32, padding: '0 8px', fontSize: 12 }} value={who} onChange={e => set('who', e.target.value)}>
              <option value="">Anyone</option>
              {team.map(p => <option key={p.email} value={p.email}>{p.name}</option>)}
            </select>
          )}
          <button type="button" style={{ ...btn('primary', true), marginLeft: 'auto' }} onClick={onNew}>+ New</button>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <Chip on={show === 'active'} onClick={() => set('show', '')}>Open</Chip>
          <Chip on={show === 'overdue'} tone="var(--red, #b0645b)" onClick={() => set('show', 'overdue')}>Overdue · {count(t => inScope(t) && isOverdue(t))}</Chip>
          <Chip on={show === 'blocked'} tone="var(--red, #b0645b)" onClick={() => set('show', 'blocked')}>Blocked · {count(t => inScope(t) && t.status === 'blocked')}</Chip>
          <Chip on={show === 'done'} tone="var(--green, #6f9a7e)" onClick={() => set('show', 'done')}>Done</Chip>
          <select aria-label="Type" style={{ ...input, width: 'auto', minHeight: 32, padding: '0 8px', fontSize: 12 }} value={kind} onChange={e => setKind(e.target.value)}>
            <option value="">All types</option>
            {TASK_KINDS.map(k => <option key={k.key} value={k.key}>{k.label}s</option>)}
          </select>
          <select aria-label="Sort" style={{ ...input, width: 'auto', minHeight: 32, padding: '0 8px', fontSize: 12 }} value={sort} onChange={e => setSort(e.target.value)}>
            <option value="due">Soonest due</option>
            <option value="priority">Priority</option>
            <option value="newest">Newest</option>
          </select>
          <input aria-label="Search tasks" placeholder="Search title, PID, person…" style={{ ...input, flex: '1 1 180px', minHeight: 32, padding: '4px 10px', fontSize: 13 }} value={q} onChange={e => setQ(e.target.value)} />
        </div>
      </div>
      {list.length === 0 && (
        <Empty title={tasks.length === 0 ? 'No tasks yet' : 'Nothing here'}>
          {tasks.length === 0 ? 'Log a task, issue or request to anyone on the team and set when you need it by. They are notified and Pulse chases the deadline.' : 'Try a different filter.'}
        </Empty>
      )}
      {list.map(t => <TaskRow key={t.id} t={t} nameOf={nameOf} onOpen={openTask} />)}
      {list.length > 0 && <div style={{ padding: '8px 14px', fontFamily: MONO, fontSize: 11, color: 'var(--text-muted, #6b6d82)' }}>{list.length} shown</div>}
    </section>
  )
}
