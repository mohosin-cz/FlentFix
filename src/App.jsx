import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { useEffect } from 'react'
import { supabase } from './lib/supabase'
import FixedTheme from './components/FixedTheme'
import { AuthProvider } from './contexts/AuthContext'
import { NotepadProvider } from './components/notepad/NotepadContext'
import Notepad from './components/notepad/Notepad'
import ProtectedRoute from './components/ProtectedRoute'
import FloatingNav from './components/FloatingNav'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import AlertWindow from './pages/AlertWindow'
import Digest from './pages/Digest'
import TeamLoad from './pages/TeamLoad'
import SetupCalendar from './pages/SetupCalendar'
import ExploreRecord from './pages/ExploreRecord'
import VisitLog from './pages/VisitLog'
import NotificationSettings from './pages/NotificationSettings'
import McpSettings from './pages/McpSettings'
import OAuthConsent from './pages/OAuthConsent'
import Meetings from './pages/Meetings'
import Tasks from './pages/Tasks'
import MeetingRoom from './pages/MeetingRoom'
import PushBridge from './components/alerts/PushBridge'
import { Navigate as Nav, useSearchParams } from 'react-router-dom'
import CommandSurface from './components/command/CommandPalette'
import { useAuth } from './contexts/AuthContext'
import { useLocation } from 'react-router-dom'

// Staff-only chrome that lives outside the routes: the ⌘K palette. Mounted
// once, inert until a session exists, and absent on the token pages a vendor
// or landlord reads — even when a staff member happens to be signed in.
const ANON_PREFIXES = ['/login', '/signup', '/reset-password', '/e/', '/wo/', '/db/', '/vi/', '/attend', '/onboard', '/asset-request', '/rate-card', '/inventory/public-rc']
function StaffGlobals() {
  const { session } = useAuth()
  const { pathname } = useLocation()
  if (!session || ANON_PREFIXES.some(p => pathname.startsWith(p))) return null
  return <><CommandSurface /><PushBridge /></>
}
import NewInspection from './pages/NewInspection'
import InspectionSummary from './pages/InspectionSummary'
import InspectionOutdoor from './pages/InspectionOutdoor'
import InspectionMode from './pages/InspectionMode'
import InspectionIndoor from './pages/InspectionIndoor'
import InspectionAppliances from './pages/InspectionAppliances'
import InspectionApplianceReport from './pages/InspectionApplianceReport'
import Estimate from './pages/Estimate'
import Properties from './pages/Properties'
import PropertyDetail from './pages/PropertyDetail'
import PropertyBin from './pages/PropertyBin'
import PropertyArchive from './pages/PropertyArchive'
import AssetRequest from './pages/AssetRequest'
import VendorInvoice from './pages/VendorInvoice'
import PropertyUtilities from './pages/PropertyUtilities'
import PropertyDesignBrief from './pages/PropertyDesignBrief'
import PropertyUtilitiesOverview from './pages/PropertyUtilitiesOverview'
import RawInspectionData from './pages/RawInspectionData'
import RateCard from './pages/RateCard'
import ExploreInventory from './pages/inventory/ExploreInventory'
import RegisterInventory from './pages/inventory/RegisterInventory'
import InventoryDashboard from './pages/inventory/InventoryDashboard'
import LogUsage from './pages/inventory/LogUsage'
import PublicRateCard from './pages/inventory/PublicRateCard'
import PurchaseHistory from './pages/inventory/PurchaseHistory'
import EstimateWorkspace from './pages/EstimateWorkspace'
import PropertyWorkOrders from './pages/PropertyWorkOrders'
import WorkOrderReport from './pages/WorkOrderReport'
import PropertyPayments from './pages/PropertyPayments'
import PaymentsAnalytics from './pages/PaymentsAnalytics'
import PaymentsImport from './pages/PaymentsImport'
import VendorWorkOrder from './pages/VendorWorkOrder'
import LandlordEstimate from './pages/LandlordEstimate'
import TaxInvoice from './pages/TaxInvoice'
import WorkOrder from './pages/WorkOrder'
import LandlordInvoice from './pages/LandlordInvoice'
import ResetPassword from './pages/ResetPassword'
import Signup from './pages/Signup'
import Flentfit from './pages/Flentfit'
import SOPs from './pages/SOPs'
import SOPSetup from './pages/SOPSetup'
import Onboard from './pages/Onboard'
import Attend from './pages/Attend'
import VendorHub from './pages/VendorHub'
import PayrollAnalytics from './pages/vendors/PayrollAnalytics'
import VendorAnalytics from './pages/vendors/VendorAnalytics'
import TaskCatalogue from './pages/TaskCatalogue'
import DesignerBrief from './pages/DesignerBrief'

function migrateLocalNotes() {
  if (localStorage.getItem('_flent_notes_migrated')) return
  const keys = Object.keys(localStorage).filter(k => k.startsWith('flent_quick_notes_'))
  for (const key of keys) {
    const pid  = key.replace('flent_quick_notes_', '')
    const note = localStorage.getItem(key)
    if (note && note.trim()) {
      supabase.from('quick_notes').upsert({ pid, note }, { onConflict: 'pid' }).then(() => {})
    }
  }
  localStorage.setItem('_flent_notes_migrated', '1')
}

export default function App() {
  useEffect(() => { migrateLocalNotes() }, [])

  return (
    <BrowserRouter>
      <AuthProvider>
      <NotepadProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route path="/alerts" element={<ProtectedRoute><AlertWindow /></ProtectedRoute>} />
          <Route path="/digest" element={<ProtectedRoute><Digest /></ProtectedRoute>} />
          <Route path="/tasks" element={<ProtectedRoute><Tasks /></ProtectedRoute>} />
          <Route path="/meetings" element={<ProtectedRoute><Meetings /></ProtectedRoute>} />
          <Route path="/meetings/:id" element={<ProtectedRoute><MeetingRoom /></ProtectedRoute>} />
          <Route path="/settings/notifications" element={<ProtectedRoute><NotificationSettings /></ProtectedRoute>} />
          <Route path="/settings/mcp" element={<ProtectedRoute><McpSettings /></ProtectedRoute>} />
          {/* reached from Supabase's OAuth server; sends to /login itself so the request survives sign-in */}
          <Route path="/oauth/consent" element={<OAuthConsent />} />
          <Route path="/team/load" element={<ProtectedRoute><TeamLoad /></ProtectedRoute>} />
          <Route
            path="/inspections/new"
            element={
              <ProtectedRoute>
                <NewInspection />
              </ProtectedRoute>
            }
          />
          <Route
            path="/inspections/mode"
            element={
              <ProtectedRoute>
                <InspectionMode />
              </ProtectedRoute>
            }
          />
          <Route
            path="/inspections/indoor"
            element={
              <ProtectedRoute>
                <InspectionIndoor />
              </ProtectedRoute>
            }
          />
          <Route
            path="/inspections/outdoor"
            element={
              <ProtectedRoute>
                <InspectionOutdoor />
              </ProtectedRoute>
            }
          />
          <Route
            path="/inspections/appliances"
            element={
              <ProtectedRoute>
                <InspectionAppliances />
              </ProtectedRoute>
            }
          />
          <Route
            path="/inspections/appliance-report"
            element={
              <ProtectedRoute>
                <InspectionApplianceReport />
              </ProtectedRoute>
            }
          />
          <Route
            path="/inspections/summary"
            element={
              <ProtectedRoute>
                <InspectionSummary />
              </ProtectedRoute>
            }
          />
          <Route path="/estimate/:id" element={<FixedTheme><Estimate /></FixedTheme>} />
          <Route path="/e/:token" element={<FixedTheme><LandlordEstimate /></FixedTheme>} />
          <Route path="/appliance-report/:id" element={<FixedTheme><InspectionApplianceReport /></FixedTheme>} />
          <Route path="/invoice/:inspectionId" element={<FixedTheme><LandlordInvoice /></FixedTheme>} />
          <Route
            path="/properties"
            element={
              <ProtectedRoute>
                <Properties />
              </ProtectedRoute>
            }
          />
          <Route
            path="/properties/archive"
            element={
              <ProtectedRoute>
                <PropertyArchive />
              </ProtectedRoute>
            }
          />
          <Route
            path="/properties/bin"
            element={
              <ProtectedRoute>
                <PropertyBin />
              </ProtectedRoute>
            }
          />
          <Route
            path="/properties/:pid"
            element={
              <ProtectedRoute>
                <PropertyDetail />
              </ProtectedRoute>
            }
          />
          <Route path="/utilities" element={<ProtectedRoute><PropertyUtilitiesOverview /></ProtectedRoute>} />
          <Route path="/calendar" element={<ProtectedRoute><SetupCalendar /></ProtectedRoute>} />
          <Route path="/explore/:id" element={<ProtectedRoute><ExploreRecord /></ProtectedRoute>} />
          <Route path="/explore/:id/log" element={<ProtectedRoute><VisitLog /></ProtectedRoute>} />
          <Route path="/pipeline" element={<PipelineRedirect />} />
          <Route path="/properties/:pid/utilities" element={<ProtectedRoute><PropertyUtilities /></ProtectedRoute>} />
          <Route path="/properties/:pid/design-brief" element={<ProtectedRoute><PropertyDesignBrief /></ProtectedRoute>} />
          <Route path="/properties/:pid/raw" element={<ProtectedRoute><RawInspectionData /></ProtectedRoute>} />
          <Route path="/properties/:pid/work-orders" element={<ProtectedRoute><PropertyWorkOrders /></ProtectedRoute>} />
          <Route path="/properties/:pid/work-orders/report" element={<ProtectedRoute><WorkOrderReport /></ProtectedRoute>} />
          {/* Static before dynamic — /properties/payments is the portfolio-wide
              view, not a property whose pid is "payments". */}
          <Route path="/properties/payments" element={<ProtectedRoute><PaymentsAnalytics /></ProtectedRoute>} />
          {/* Admin only and linked from nowhere — the RLS policy is the gate,
              this just keeps it out of everyone else's way. */}
          <Route path="/admin/tasks" element={<ProtectedRoute><TaskCatalogue /></ProtectedRoute>} />
          <Route path="/properties/:pid/payments" element={<ProtectedRoute><PropertyPayments /></ProtectedRoute>} />
          <Route path="/properties/:pid/payments/import" element={<ProtectedRoute><PaymentsImport /></ProtectedRoute>} />
          <Route path="/properties/:pid/estimates" element={<ProtectedRoute><EstimateWorkspace /></ProtectedRoute>} />
          <Route path="/tax-invoice/:id" element={<ProtectedRoute><FixedTheme><TaxInvoice /></FixedTheme></ProtectedRoute>} />
          <Route path="/inspections/:inspectionId/raw" element={<ProtectedRoute><RawInspectionData /></ProtectedRoute>} />
          <Route path="/rate-card" element={<FixedTheme><RateCard /></FixedTheme>} />
          <Route path="/inventory" element={<ProtectedRoute><ExploreInventory /></ProtectedRoute>} />
          <Route path="/inventory/register" element={<ProtectedRoute><RegisterInventory /></ProtectedRoute>} />
          <Route path="/inventory/dashboard" element={<ProtectedRoute><InventoryDashboard /></ProtectedRoute>} />
          <Route path="/inventory/usage" element={<ProtectedRoute><LogUsage /></ProtectedRoute>} />
          <Route path="/inventory/public-rc" element={<FixedTheme><PublicRateCard /></FixedTheme>} />
          <Route path="/inventory/history" element={<ProtectedRoute><PurchaseHistory /></ProtectedRoute>} />
          <Route
            path="/work-order"
            element={
              <ProtectedRoute>
                <WorkOrder />
              </ProtectedRoute>
            }
          />
          <Route
            path="/flentfit"
            element={
              <ProtectedRoute>
                <Flentfit />
              </ProtectedRoute>
            }
          />
          <Route
            path="/sops"
            element={
              <ProtectedRoute>
                <SOPs />
              </ProtectedRoute>
            }
          />
          <Route
            path="/sops/setup"
            element={
              <ProtectedRoute>
                <SOPSetup />
              </ProtectedRoute>
            }
          />
          <Route path="/onboard" element={<FixedTheme><Onboard /></FixedTheme>} />
          <Route path="/asset-request" element={<FixedTheme><AssetRequest /></FixedTheme>} />
          <Route path="/vi/:token" element={<FixedTheme><VendorInvoice /></FixedTheme>} />
          <Route path="/attend" element={<FixedTheme><Attend /></FixedTheme>} />
          <Route path="/wo/:token" element={<FixedTheme><VendorWorkOrder /></FixedTheme>} />
          <Route path="/db/:token" element={<FixedTheme><DesignerBrief /></FixedTheme>} />
          <Route path="/vendors" element={<ProtectedRoute><VendorHub /></ProtectedRoute>} />
          <Route path="/vendors/analytics" element={<ProtectedRoute><VendorAnalytics /></ProtectedRoute>} />
          <Route path="/vendors/payroll/analytics" element={<ProtectedRoute><PayrollAnalytics /></ProtectedRoute>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <FloatingNav />
        <StaffGlobals />
        <Notepad />
      </NotepadProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}

// The Pipeline page became prospects in the journey: old links (and old
// notifications) go to the prospect's record, or to the calendar.
function PipelineRedirect() {
  const [params] = useSearchParams()
  const r = params.get('r')
  return <Nav to={r ? `/explore/${r}` : '/calendar'} replace />
}
