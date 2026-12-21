import { useState, useEffect, useCallback, useMemo } from 'react'
import AppHeader from '../components/AppHeader'
import WorkQueue from '../components/home/WorkQueue'
import MyDesk, { useDesk } from '../components/home/MyDesk'
import TeamView, { useTeam } from '../components/home/TeamView'
import SetupOpsDesk from '../components/home/SetupOpsDesk'
import HomeTasks from '../components/home/HomeTasks'
import { useTeam as useStaff } from '../components/meetings/kit'
import { useJourneyHome, greetingWord } from '../components/home/JourneyPanels'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'

// Home: my desk on top, the work queue under it.
//
// The desk is tailored to whoever is signed in — their properties, what
// changed since they last looked, what is waiting on them. An admin can view
// anyone's desk. One journey-engine read feeds both halves, so the counts on
// the desk and the rows in the queue always agree.
// One typeface on Home: the nav's (Urbanist). Numbers stay aligned with tabular figures.
const MONO = "var(--font-nav, 'Urbanist', 'Poppins', sans-serif)"
const firstName = (email) => { const s = (email || '').split('@')[0]; return s ? s[0].toUpperCase() + s.slice(1) : '' }

export default function Dashboard() {
  const { session } = useAuth()
  const me = (session?.user?.email || '').toLowerCase()
  const home = useJourneyHome('all')
  const [viewing, setViewing] = useState('')            // admin: someone else's desk
  const desk = useDesk(home.seen?.prev_seen_at, viewing || null, !home.loading)
  const [pick, setPick] = useState(null)
  const [team, setTeam] = useState([])
  const isAdmin = !!desk.data?.is_admin || !!viewing
  // profiles.job: a setup ops associate opens on the Setup ops board
  const [job, setJob] = useState(null)
  useEffect(() => {
    const id = session?.user?.id
    if (id) supabase.from('profiles').select('job').eq('id', id).maybeSingle().then(({ data }) => setJob(data?.job || null))
  }, [session?.user?.id])
  const isOps = job === 'setup_ops'
  // admins open on the team, setup ops on their board; the choice is remembered on this device
  const [picked, setTab] = useState(() => { try { return localStorage.getItem('pulse.home.tab') } catch { return null } })
  const tab = picked || (isOps ? 'ops' : 'team')
  useEffect(() => { if (picked) try { localStorage.setItem('pulse.home.tab', picked) } catch { /* private window */ } }, [picked])
  const tabs = [...(isAdmin ? [['team', 'Team']] : []), ...(isAdmin || isOps ? [['ops', 'Setup ops']] : []), ['mine', 'My work']]
  const showTeam = isAdmin && tab === 'team' && !viewing
  const showOps = (isAdmin || isOps) && tab === 'ops' && !viewing
  const teamData = useTeam(isAdmin && tab === 'team' && !home.loading)

  useEffect(() => {
    supabase.rpc('team_members').then(({ data }) => setTeam((data || []).filter(t => t.email.endsWith('@flent.in') && t.properties > 0)))
  }, [])
  // Whose desk an admin can open: everyone who owns properties, plus people with
  // a job on Pulse who own none (setup ops works every property and owns none —
  // the picker used to leave them out).
  const staff = useStaff()
  const deskPeople = useMemo(() => [
    ...team.map(t => ({ email: t.email, note: String(t.properties) })),
    ...staff.filter(p => p.job && !team.some(t => t.email === p.email)).map(p => ({ email: p.email, name: p.name.split(' ')[0], note: p.job.replace(/_/g, ' ') })),
  ], [team, staff])

  const reloadAll = useCallback(() => { home.reload(); desk.reload(); if (showTeam) teamData.reload() }, [home, desk, teamData, showTeam])
  const who = viewing || me

  return (
    <div style={{ minHeight: '100svh', background: 'var(--bg, #16171f)', display: 'flex', flexDirection: 'column', fontFamily: "var(--font-nav, 'Urbanist', 'Poppins', sans-serif)", color: 'var(--text, #e8e8f0)' }}>
      <AppHeader />
      <main style={{ flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px 14px', flexWrap: 'wrap', padding: '16px 20px 0' }}>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600 }}>
            {viewing ? `${firstName(viewing)}’s desk` : showTeam ? `${greetingWord()}, ${firstName(me)} — here’s the team` : showOps ? `${greetingWord()}, ${firstName(me)} — setup ops` : `${greetingWord()}, ${firstName(me)}`}
          </h1>
          <span style={{ fontFamily: MONO, fontSize: 12, color: 'var(--text-muted, #6b6d82)' }}>
            {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}
          </span>
          {tabs.length > 1 && (
            <span role="group" aria-label="Home view" style={{ marginLeft: 'auto', display: 'inline-flex', border: '1px solid var(--border, #2e3040)', borderRadius: 8, overflow: 'hidden' }}>
              {tabs.map(([k, l]) => {
                const on = viewing ? k === 'mine' : tab === k
                return <button key={k} type="button" aria-pressed={on} onClick={() => { setTab(k); setViewing('') }}
                  style={{ minHeight: 34, padding: '0 14px', border: 'none', background: on ? 'rgba(200,150,62,0.12)' : 'transparent', color: on ? 'var(--accent, #c8963e)' : 'var(--text-dim, #9394a8)', fontFamily: MONO, fontSize: 12, fontWeight: on ? 700 : 500, cursor: 'pointer' }}>{l}</button>
              })}
            </span>
          )}
          {isAdmin && deskPeople.length > 0 && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: MONO, fontSize: 12, color: 'var(--text-dim, #9394a8)' }}>
              View desk of
              <select value={viewing} onChange={e => setViewing(e.target.value === me ? '' : e.target.value)}
                style={{ minHeight: 34, padding: '0 8px', borderRadius: 8, border: '1px solid var(--border, #2e3040)', background: 'var(--bg-input, #252731)', color: 'var(--text, #e8e8f0)', fontFamily: MONO, fontSize: 12 }}>
                <option value="">Me</option>
                {deskPeople.filter(t => t.email !== me).map(t => <option key={t.email} value={t.email}>{t.name || firstName(t.email)} · {t.note}</option>)}
              </select>
            </label>
          )}
        </div>
        {me && <div style={{ padding: '14px 20px 0' }}><HomeTasks who={who} me={me} team={showTeam} /></div>}
        {showOps ? <SetupOpsDesk home={home} me={me} />
          : showTeam
          ? <TeamView home={home} team={teamData} onViewDesk={(email) => setViewing(email === me ? '' : email)} onPickView={(key) => setPick({ key, at: Date.now() })}
              queue={<WorkQueue key="team" home={home} pickView={pick} scope="team" title="Team’s open work" embedded />} />
          : <MyDesk key={who} home={home} desk={desk} viewing={viewing} onPickView={(key) => setPick({ key, at: Date.now() })} onChanged={reloadAll} />}
        {!showTeam && !showOps && <WorkQueue key={`mine:${viewing || ''}`} home={home} pickView={pick} scope="mine" viewAs={viewing || ''} title={viewing ? `${firstName(viewing)}’s queue` : 'Your queue'} />}
      </main>
    </div>
  )
}
