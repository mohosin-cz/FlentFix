import { useState, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { TabBar } from '../components/ui'
import { supabase } from '../lib/supabase'
import { useIsMobile } from '../hooks/useIsMobile'
import { onboardUrl } from '../utils/vendorHub'
import ShareSheet from '../components/vendor/ShareSheet'
import EditRequestsSheet from '../components/vendor/EditRequestsSheet'
import OnboardingTab from './vendors/OnboardingTab'
import AttendanceTab from './vendors/AttendanceTab'
import PayrollTab from './vendors/PayrollTab'
import AssetsTab from './vendors/AssetsTab'
import LeaveTab from './vendors/LeaveTab'
import ExpensesTab from './vendors/ExpensesTab'
import NotifyTab from './vendors/NotifyTab'
import HomeMark from '../components/HomeMark'

// Tab registry — new tabs slot in here with their own component; the shell does
// not need to change.
const TABS = [
  { key: 'onboarding', label: 'Onroll vendors', Comp: OnboardingTab },
  { key: 'attendance', label: 'Attendance', Comp: AttendanceTab },
  { key: 'leave',      label: 'Leave',      Comp: LeaveTab },
  { key: 'payroll',    label: 'Payroll',    Comp: PayrollTab },
  { key: 'expenses',   label: 'Expenses',   Comp: ExpensesTab },
  { key: 'assets',     label: 'Assets',     Comp: AssetsTab },
  { key: 'notify',     label: 'Notifications', Comp: NotifyTab },
  { key: 'exit',       label: 'Exit',       Comp: null },
]

// ── clearly-a-placeholder (not a broken empty state) ────────────────────────
function ComingSoon({ label }) {
  return (
    <div style={{ padding: '48px 24px', textAlign: 'center', border: '1px dashed var(--border-dash, #3a3d52)', borderRadius: 12, marginTop: 8 }}>
      <div style={{ fontSize: 30, marginBottom: 10 }}>🛠️</div>
      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text, #e8e8f0)' }}>{label} — coming soon</div>
      <div style={{ fontSize: 12, color: 'var(--text-muted, #6b6d82)', marginTop: 6, lineHeight: 1.5, maxWidth: 320, marginLeft: 'auto', marginRight: 'auto' }}>
        This part of the vendor hub isn’t built yet. It will arrive as a tab here, right alongside Onboarding.
      </div>
    </div>
  )
}

export default function VendorHub() {
  const navigate = useNavigate()
  // The tab lives in the URL, not in state. It used to reset to Onroll on every
  // reload, which on a page people keep open all day means losing your place
  // for a refresh. It also makes a tab linkable — /vendors?tab=payroll.
  const [params, setParams] = useSearchParams()
  const fromUrl = TABS.findIndex(t => t.key === params.get('tab'))
  const tab = fromUrl >= 0 ? fromUrl : 0
  const setTab = (i) => {
    // replace, not push: switching tabs should not stack up history entries
    // that Back then has to walk through to leave the page.
    const next = new URLSearchParams(params)
    next.set('tab', TABS[i].key)
    setParams(next, { replace: true })
  }
  const [sharing, setSharing] = useState(false)
  const [showReq, setShowReq] = useState(false)
  const [reqCount, setReqCount] = useState(0)
  const [leaveCount, setLeaveCount] = useState(0)
  const [expCount, setExpCount] = useState(0)
  const phone = useIsMobile(640)

  useEffect(() => {
    supabase.from('vendor_edit_requests').select('id', { count: 'exact', head: true })
      .in('status', ['requested', 'submitted']).then(({ count }) => setReqCount(count || 0))
  }, [])

  // Leave waiting for a decision, on the tab itself — kept live so the number
  // drops the moment someone approves from any screen.
  useEffect(() => {
    const count = () => supabase.from('vendor_leaves').select('id', { count: 'exact', head: true })
      .eq('status', 'pending').then(({ count: n, error }) => { if (!error) setLeaveCount(n || 0) })
    count()
    const ch = supabase.channel('vendor-leave-count')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vendor_leaves' }, count)
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [])

  // Bills waiting to be checked, on the tab itself. Re-counted when the page
  // is looked at again, since a vendor files them from a phone somewhere else.
  useEffect(() => {
    let alive = true
    const count = () => supabase.from('vendor_expenses').select('id', { count: 'exact', head: true })
      .eq('status', 'submitted').then(({ count: n, error }) => { if (alive && !error) setExpCount(n || 0) })
    count()
    window.addEventListener('focus', count)
    const timer = setInterval(count, 60000)
    return () => { alive = false; window.removeEventListener('focus', count); clearInterval(timer) }
  }, [tab])

  const ActiveComp = TABS[tab].Comp

  return (
    <div style={{ minHeight: '100svh', background: 'var(--bg, #16171f)', display: 'flex', flexDirection: 'column', fontFamily: 'var(--font-sans, Poppins, sans-serif)', color: 'var(--text, #e8e8f0)' }}>
      {/* header */}
      <header style={{
        display: 'flex', alignItems: 'center', gap: 10, padding: '0 16px', minHeight: 56,
        paddingTop: 'env(safe-area-inset-top)', background: 'var(--bg-panel, #1e2028)',
        borderBottom: '1px solid var(--border, #2e3040)', position: 'sticky', top: 0, zIndex: 100,
      }}>
        <HomeMark />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="pulse-title" style={{ fontSize: 15.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {phone ? 'Vendors' : 'Vendor Management'}
          </div>
        </div>
        {/* The whole of vendor management in one place, rather than payroll
            being the only area with an analysis behind it. */}
        <button onClick={() => navigate('/vendors/analytics')} title="Vendor analytics" style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, padding: '8px 11px', background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)', borderRadius: 8, color: 'var(--text-dim, #9394a8)', cursor: 'pointer', fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono, monospace)' }}>
          <span style={{ fontSize: 14 }}>◔</span>
          {!phone && <span>Analytics</span>}
        </button>
        <button onClick={() => setShowReq(true)} title="Profile edit requests" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, padding: '8px 11px', background: 'var(--bg-input, #252731)', border: '1px solid var(--border, #2e3040)', borderRadius: 8, color: 'var(--text-dim, #9394a8)', cursor: 'pointer', fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono, monospace)' }}>
          <span style={{ fontSize: 14 }}>🔔</span>
          {!phone && <span>Requests</span>}
          {reqCount > 0 && <span style={{ position: 'absolute', top: -6, right: -6, minWidth: 18, height: 18, padding: '0 4px', borderRadius: 9, background: 'var(--red, #b0645b)', color: '#fff', fontSize: 10, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-mono, monospace)' }}>{reqCount}</span>}
        </button>
        <button onClick={() => setSharing(true)} style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0, padding: '8px 12px', background: 'rgba(200,150,62,0.10)', border: '1px solid var(--accent, #c8963e)', borderRadius: 8, color: 'var(--accent, #c8963e)', cursor: 'pointer', fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono, monospace)' }}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M11 5.5a2 2 0 10-1.9-2.6L6.3 4.6a2 2 0 100 2.8l2.8 1.7a2 2 0 10.6-1L7 6.4a2 2 0 000-.8l2.8-1.7A2 2 0 0011 5.5z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"/></svg>
          {!phone && <span>Share link</span>}
        </button>
      </header>

      <div style={{ position: 'sticky', top: 'calc(env(safe-area-inset-top) + 56px)', zIndex: 90 }}>
        <TabBar tabs={TABS.map(t => (t.key === 'leave' && leaveCount ? `${t.label} · ${leaveCount}` : t.key === 'expenses' && expCount ? `${t.label} · ${expCount}` : t.label))} active={tab} onChange={setTab} variant="nav" />
      </div>

      <div style={{ flex: 1, padding: '16px', paddingBottom: 'calc(80px + env(safe-area-inset-bottom))' }}>
        {ActiveComp ? <ActiveComp /> : <ComingSoon label={TABS[tab].label} />}
      </div>

      {sharing && <ShareSheet title="Share onboarding link" subtitle="Point a candidate’s phone at this to open the form at site." url={onboardUrl()} onClose={() => setSharing(false)} />}
      {showReq && <EditRequestsSheet onClose={() => setShowReq(false)} onChange={setReqCount} />}
    </div>
  )
}
