import { useState, useEffect, useRef, useMemo, useCallback, Component } from 'react'
import { HIGH_VALUE_VIDEO_THRESHOLD, validateProofVideo } from '../utils/proofVideo'
import EstimateDashboard from '../components/estimate/EstimateDashboard'
import ItemDrawer from '../components/estimate/ItemDrawer'
import RateDrawer from '../components/estimate/RateDrawer'
import VersionsDrawer from '../components/estimate/VersionsDrawer'
import BulkBar, { SelBox } from '../components/estimate/BulkBar'
import { MediaLightbox, TypeSeg, ScoreChip, MediaCell, FilterSelect } from '../components/estimate/parts'
import { CSS } from '../components/estimate/workbenchCss'
import { uiType, dbType, tc, fmt, itemTot, getScore, needsPricing, invPrice, maxSort, isCosted, isActuals, bulkTargets, mediaKey } from '../utils/estimateHelpers'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { reconcileEstimate, resolveInspectionWithData } from '../utils/generateEstimate'
import { uploadMedia } from '../utils/mediaUtils'
import { logActivity } from '../utils/activityUtils'
import DisputeThread from '../components/DisputeThread'
import QueryThread from '../components/QueryThread'
import LogoSpinner from '../components/LogoSpinner'
import { useHashScroll } from '../hooks/useHashScroll'
import HomeMark from '../components/HomeMark'

// ─── Constants ────────────────────────────────────────────────────────────────

const VALID_COLUMNS = new Set([
  'issue_description','item_name','area','trade','action','warranty',
  'material_description','material_cost','labour_description','labour_cost',
  'qty','cost_type','status','sort_order',
])

// DB cost_type: 'priced' | 'actuals' | 'nil'  ↔  UI type: 'priced' | 'actual' | 'none'
// Sentinel for "this field is empty" in a facet filter. Not a real value, so
// it cannot collide with a trade or area someone actually typed.
const FACET_BLANK = '\u0000blank'

// A line can take a decision unless it is off the estimate.
const canDecide = (i) => !['removed', 'excluded'].includes(i.status)

const REASON_SHORT = {
  why_needed: 'why?', more_photos: 'photos', cost_breakdown: 'cost?',
  self_arrange: 'self', not_needed: 'not needed', price_too_high: 'price',
  already_fixed: 'fixed', question: 'query',
}

// ─── Error boundary ───────────────────────────────────────────────────────────

class WbErrorBoundary extends Component {
  constructor(props) { super(props); this.state = { err: null } }
  static getDerivedStateFromError(err) { return { err } }
  render() {
    if (!this.state.err) return this.props.children
    return (
      <div style={{ minHeight:'100vh',background:'#0c0d11',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:12,padding:24,fontFamily:'var(--font-mono, monospace)' }}>
        <div style={{ fontSize:12,color:'#d07050',fontWeight:700 }}>Workbench error</div>
        <div style={{ fontSize:11,color:'#595e69',maxWidth:480,textAlign:'center',wordBreak:'break-word' }}>{String(this.state.err)}</div>
        <button onClick={() => { this.setState({ err:null }); window.location.reload() }}
          style={{ marginTop:8,padding:'8px 20px',background:'none',border:'1px solid #23272f',borderRadius:5,color:'#868a94',cursor:'pointer',fontFamily:'inherit',fontSize:11 }}>
          Reload
        </button>
      </div>
    )
  }
}

// ─── Main component ───────────────────────────────────────────────────────────

function EstimateWorkbenchInner() {
  const { id }   = useParams()
  const navigate = useNavigate()

  const [estimate, setEstimate]         = useState(null)
  const [views, setViews]               = useState([])      // landlord 'viewed' events, newest first
  const [statusF, setStatusF]           = useState('all')   // all | approved | disputed | pending
  const [tradeF, setTradeF]             = useState('all')   // lowercased trade
  const [areaF,  setAreaF]              = useState('all')   // lowercased area
  const [typeF,  setTypeF]              = useState('all')   // priced | actual | none | needs
  const [condF,  setCondF]              = useState('all')   // replace | repair | ok | unscored
  const [flagF,  setFlagF]              = useState('all')   // nophoto | noproof | query
  const [items, setItems]               = useState([])
  const [inspection, setInspection]     = useState(null)
  const [loading, setLoading]           = useState(true)
  const [error, setError]               = useState(null)
  const [userEmail, setUserEmail]       = useState(null)
  const [versionCount, setVersionCount] = useState(1)
  const [mediaMap, setMediaMap]         = useState({})

  const [pinnedId, setPinnedId]           = useState(null)
  // A lineage link lands on #row-<id>: scroll there and open the drawer on it.
  useHashScroll(!loading && items.length > 0, { prefix: 'row-', onHit: setPinnedId })
  const [rateDrawerOpen, setRateDrawerOpen] = useState(false)
  const [versionsOpen, setVersionsOpen]   = useState(false)
  const [linkBusy, setLinkBusy]           = useState(false)
  const [ctxMenu, setCtxMenu]             = useState(null)
  const [collapsed, setCollapsed]         = useState(new Set())
  const [notesEditing, setNotesEditing]   = useState(false)
  const [notesDraft, setNotesDraft]       = useState('')
  const [savingNotes, setSavingNotes]     = useState(false)
  const [generating, setGenerating]       = useState(false)
  const [copied, setCopied]               = useState(false)
  const [locking, setLocking]             = useState(false)
  const [sending, setSending]             = useState(false)
  const [sendError, setSendError]         = useState(null)
  // A save that didn't land is said out loud — it used to revert silently,
  // and a cost typed in looked like it "didn't reflect" (PID 265, Oct 2026).
  const [saveError, setSaveError]         = useState(null)   // { text, retry }
  // Landlord access: the code that, with an email, opens the link. Shown to
  // staff here and posted to Slack on Send. { code, slack: 'posting'|'posted'|string(error) }
  const [access, setAccess]               = useState(null)
  const [accessOpen, setAccessOpen]       = useState(false)
  const [accessCopied, setAccessCopied]   = useState(false)
  // what the exploratory visit guessed this would cost, to compare with the estimate
  const [exGuess, setExGuess]             = useState(null)
  const [lightbox, setLightbox]           = useState(null)
  const [disputeMap, setDisputeMap]       = useState({})
  const [drawerInitTab, setDrawerInitTab] = useState('details')
  const [pulseIds, setPulseIds]           = useState(new Set())
  // Lines ticked for a bulk decision, and the anchor for shift-click ranges.
  const [sel, setSel]                     = useState(() => new Set())
  const selAnchor                         = useRef(null)
  const [bulkFlash, setBulkFlash]         = useState(null)
  const initialQueryIds                   = useRef(null)
  const prevDisputeMapRef                 = useRef({})

  // Group headers stick under the command bar, so they need its real height —
  // measured, not assumed, because the bar wraps to three rows on a phone.
  // A callback ref rather than useRef + useEffect: the header unmounts while
  // the page is loading, and an effect would leave the observer watching the
  // detached node, pinning --cmd-h to whatever it measured first.
  const cmdRoRef = useRef(null)
  const cmdRef = useCallback(node => {
    cmdRoRef.current?.disconnect()
    if (!node) { document.documentElement.style.removeProperty('--cmd-h'); return }
    const apply = () => document.documentElement.style.setProperty('--cmd-h', `${Math.round(node.getBoundingClientRect().height)}px`)
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(node)
    cmdRoRef.current = ro
  }, [])

  const dragRef          = useRef(null)   // { itemId, trade }
  const activityTimers   = useRef(new Map())
  const activityFirstOld = useRef(new Map())
  const [dragOverId,    setDragOverId]    = useState(null)
  const [dragOverTrade, setDragOverTrade] = useState(null)

  // Both loaders are declared above loadData because it calls them. itemsRef
  // keeps loadMedia's "default to current items" behaviour without making the
  // callback depend on items, which would rebuild it on every edit.
  const itemsRef = useRef([])
  useEffect(() => { itemsRef.current = items }, [items])

  const loadDisputes = useCallback(async (estId) => {
    const { data } = await supabase.from('estimate_disputes').select('*').eq('estimate_id', estId).order('created_at', { ascending: true })
    if (!data) return
    const m = {}
    for (const d of data) { if (!m[d.estimate_item_id]) m[d.estimate_item_id] = []; m[d.estimate_item_id].push(d) }
    setDisputeMap(m)
  }, [])

  const loadMedia = useCallback(async (itemsList) => {
    // A line that came from the inspection keeps its media on the inspection
    // finding (line_item_id). A line added here on the workbench has no
    // finding, so its media hangs off the estimate line itself
    // (estimate_item_id). Both land in one map, keyed by mediaKey(item).
    const list = itemsList || itemsRef.current
    const ids = list.map(i => i.line_item_id).filter(Boolean)
    const ownIds = list.filter(i => !i.line_item_id).map(i => i.id)
    if (!ids.length && !ownIds.length) { setMediaMap({}); return }
    const cols = 'id,line_item_id,estimate_item_id,url,type,is_proof_video'
    const [a, b] = await Promise.all([
      ids.length ? supabase.from('line_item_media').select(cols).in('line_item_id', ids).order('id', { ascending: true }) : { data: [] },
      ownIds.length ? supabase.from('line_item_media').select(cols).in('estimate_item_id', ownIds).order('id', { ascending: true }) : { data: [] },
    ])
    if (a.data && b.data) {
      const map = {}
      ;[...a.data, ...b.data].forEach(m => { const k = m.line_item_id || m.estimate_item_id; if (!map[k]) map[k]=[]; map[k].push(m) })
      setMediaMap(map)
    }
  }, [])

  // Declared here, not further down: the keyboard handler below closes over it,
  // and reading it after the fact meant locking an estimate left the shortcuts
  // still able to edit until something else re-ran the effect.
  const isLocked = !!estimate?.locked
  // A final estimate is closed for everyone; the database refuses the write
  // anyway (estimate_final_lock.sql), this just says so before trying.
  const FINAL_MSG = 'This estimate is marked final — it can no longer be changed.'
  function blockedFinal() {
    if (!isLocked) return false
    setSaveError({ text: FINAL_MSG, retry: null })
    return true
  }

  // ── Load ─────────────────────────────────────────────────────────────────────

  // Declared before the effect that runs it, and memoised on id, so the effect
  // can depend on it honestly instead of relying on hoisting.
  const loadData = useCallback(async () => {
    setLoading(true)
    const [{ data: { user } }, { data: est }] = await Promise.all([
      supabase.auth.getUser(),
      supabase.from('estimates').select('id,pid,inspection_id,status,notes,share_token,created_at,created_by,total,current_version,locked,locked_at,locked_by,first_viewed_at,approved_by_name,approved_at,sent_at,sent_total,link_revoked_at,link_revoked_by').eq('id', id).maybeSingle(),
    ])
    setUserEmail(user?.email || null)
    if (!est) { setError('Estimate not found'); setLoading(false); return }
    setEstimate(est)
    setNotesDraft(est.notes || '')

    // Try join with inspection_line_items for score/notes; fallback to plain select
    let itemsData = null
    const { data: d1, error: e1 } = await supabase
      .from('estimate_items')
      .select('*, inspection_line_items(item_score, notes, availability_status, action)')
      .eq('estimate_id', id)
      .order('sort_order')
    if (e1) {
      const { data: d2 } = await supabase.from('estimate_items').select('*').eq('estimate_id', id).order('sort_order')
      itemsData = d2
    } else {
      itemsData = d1
    }

    const [inspRes, estCountRes, viewRes] = await Promise.all([
      supabase.from('inspections').select('id,pid,house_type,inspection_date').eq('id', est.inspection_id).maybeSingle(),
      supabase.from('estimates').select('id').eq('pid', est.pid),
      supabase.from('estimate_events').select('created_at')
        .eq('estimate_id', id).eq('event_type', 'viewed').order('created_at', { ascending: false }),
    ])
    const fetched = itemsData || []
    setItems(fetched)
    setInspection(inspRes.data || null)
    setVersionCount(estCountRes.data?.length || 1)
    setViews(viewRes.data || [])
    setLoading(false)
    loadMedia(fetched)
    loadDisputes(id)

    // Auto-backfill stored total if null (first open after migration or after regenerate)
    if (est.total == null) {
      const firmTotal = fetched
        .filter(i => !['removed', 'excluded', 'rejected'].includes(i.status) && isCosted(i))
        .reduce((s, i) => s + ((parseFloat(i.material_cost) || 0) + (parseFloat(i.labour_cost) || 0)) * (i.qty || 1), 0)
      supabase.from('estimates').update({ total: firmTotal }).eq('id', id)
        .then(() => setEstimate(prev => prev ? { ...prev, total: firmTotal } : prev))
    }
  }, [id, loadMedia, loadDisputes])

  useEffect(() => { loadData() }, [loadData])


  function updateMediaList(key, fn) {
    setMediaMap(p => ({ ...p, [key]: fn(p[key]||[]) }))
  }
  // Which column a new media row for this line goes under.
  const mediaOwner = item => item.line_item_id ? { line_item_id: item.line_item_id } : { estimate_item_id: item.id }
  const rowKey = m => m.line_item_id || m.estimate_item_id
  const mediaFail = (what, e) => {
    console.error(`[${what}]`, e?.message || e)
    setSaveError({ text: `Could not ${what} — ${e?.message || 'upload failed'}. Try again.`, retry: null })
  }

  async function handleAddMedia(item, files) {
    if (blockedFinal()) return
    const key = mediaKey(item)
    for (const file of files) {
      const baseName = `workbench/${key}/${Date.now()}`
      let publicUrl
      try { publicUrl = await uploadMedia(supabase, file, baseName); if (!publicUrl) continue }
      catch (e) { mediaFail('add the file', e); continue }
      const type = file.type.startsWith('video') ? 'video' : 'image'
      const { data: row, error } = await supabase.from('line_item_media').insert({ ...mediaOwner(item), url: publicUrl, type }).select().single()
      if (error) { mediaFail('add the file', error); continue }
      if (row) updateMediaList(key, prev => [...prev, row])
    }
  }

  async function handleDeleteMedia(m) {
    if (blockedFinal()) return
    if (!window.confirm('Delete this file?')) return
    const { error } = await supabase.from('line_item_media').delete().eq('id', m.id)
    if (error) { mediaFail('delete the file', error); return }
    const sp = m.url.split('/object/public/inspection-media/')[1]
    if (sp) await supabase.storage.from('inspection-media').remove([decodeURIComponent(sp)])
    updateMediaList(rowKey(m), prev => prev.filter(x => x.id !== m.id))
  }

  async function handleReplaceMedia(m, file) {
    if (blockedFinal()) return
    const baseName = `workbench/${rowKey(m)}/${Date.now()}`
    let publicUrl
    try { publicUrl = await uploadMedia(supabase, file, baseName); if (!publicUrl) return }
    catch (e) { mediaFail('replace the file', e); return }
    const type = file.type.startsWith('video') ? 'video' : 'image'
    const { error } = await supabase.from('line_item_media').update({ url: publicUrl, type }).eq('id', m.id)
    if (error) { mediaFail('replace the file', error); return }
    const sp = m.url.split('/object/public/inspection-media/')[1]
    if (sp) await supabase.storage.from('inspection-media').remove([decodeURIComponent(sp)])
    updateMediaList(rowKey(m), prev => prev.map(x => x.id===m.id ? { ...x, url:publicUrl, type } : x))
  }

  async function handleSetPrimary(item, target) {
    if (blockedFinal()) return
    const lineItemId = mediaKey(item)
    const list = mediaMap[lineItemId] || []
    if (list.length < 2) return
    const primary = list[0]
    if (primary.id === target.id) return
    await Promise.all([
      supabase.from('line_item_media').update({ url:target.url, type:target.type }).eq('id', primary.id),
      supabase.from('line_item_media').update({ url:primary.url, type:primary.type }).eq('id', target.id),
    ])
    updateMediaList(lineItemId, prev => prev.map(x => {
      if (x.id === primary.id) return { ...x, url:target.url, type:target.type }
      if (x.id === target.id)  return { ...x, url:primary.url, type:primary.type }
      return x
    }))
  }

  async function handleAddProofVideo(item, file) {
    if (blockedFinal()) return
    const lineItemId = mediaKey(item)
    try {
      await validateProofVideo(file)
    } catch (err) {
      alert(err.message); return
    }
    const baseName = `workbench/${lineItemId}/${Date.now()}_proof`
    let publicUrl
    try { publicUrl = await uploadMedia(supabase, file, baseName); if (!publicUrl) return }
    catch (e) { mediaFail('add the proof video', e); return }
    const { data: row, error } = await supabase.from('line_item_media').insert({ ...mediaOwner(item), url: publicUrl, type: 'video', is_proof_video: true }).select().single()
    if (error) { mediaFail('add the proof video', error); return }
    if (row) updateMediaList(lineItemId, prev => [...prev, row])
  }

  // ── Item ops ──────────────────────────────────────────────────────────────────

  function scheduleLog(itemId, itemName, field, oldVal, newVal) {
    const key = `${itemId}:${field}`
    if (!activityFirstOld.current.has(key)) {
      activityFirstOld.current.set(key, String(oldVal ?? ''))
    }
    clearTimeout(activityTimers.current.get(key))
    activityTimers.current.set(key, setTimeout(() => {
      const firstOld = activityFirstOld.current.get(key) ?? ''
      activityFirstOld.current.delete(key)
      activityTimers.current.delete(key)
      const nv = String(newVal ?? '')
      if (firstOld === nv) return
      logActivity(supabase, id, { action: 'edit', field, old_value: firstOld, new_value: nv, item_id: itemId, item_name: itemName, changed_by: userEmail })
    }, 2000))
  }

  async function updateItem(itemId, updates) {
    if (blockedFinal()) return
    const safe = {}
    for (const [k, v] of Object.entries(updates)) {
      if (VALID_COLUMNS.has(k)) safe[k] = v
    }
    if (!Object.keys(safe).length) return
    const prev = items.find(i => i.id === itemId)
    const newItems = items.map(i => i.id === itemId ? { ...i, ...safe } : i)
    setItems(() => newItems)
    // .select() so a write that touched no row (signed out, no permission)
    // counts as a failure instead of looking saved; an expired sign-in is
    // refreshed and the write tried once more.
    const write = () => supabase.from('estimate_items').update(safe).eq('id', itemId).select('id, status, approved_at, approved_by_email')
    let { data: wrote, error: err } = await write()
    if (err && /jwt|token|expired|401|not authenticated/i.test(err.message || '')) {
      await supabase.auth.refreshSession().catch(() => {})
      ;({ data: wrote, error: err } = await write())
    }
    if (!err && !(wrote || []).length) err = { message: 'nothing was saved — you may have been signed out. Refresh the page and sign in again.' }
    if (err) {
      console.error('[updateItem]', err.message)
      setItems(p => p.map(i => i.id === itemId ? prev : i))
      const what = Object.keys(safe).map(k => k.replace(/_/g, ' ')).join(', ')
      setSaveError({ text: `Couldn’t save ${what} for “${prev?.item_name || 'this line'}” — ${err.message}`, retry: () => { setSaveError(null); updateItem(itemId, updates) } })
    } else {
      setSaveError(null)
      // Repricing a line the landlord approved puts it back to pending (a DB
      // trigger) — take the row's status from the write, not from before it.
      const row = wrote[0]
      if (row.status !== prev?.status) setItems(p => p.map(i => i.id === itemId ? { ...i, status: row.status, approved_at: row.approved_at, approved_by_email: row.approved_by_email } : i))
      // estimates.total / sent_total / status are kept by DB triggers — read them back
      if (['material_cost', 'labour_cost', 'qty', 'cost_type'].some(k => k in safe)) {
        supabase.from('estimates').select('status, total, sent_total').eq('id', id).maybeSingle()
          .then(({ data }) => { if (data) setEstimate(e => ({ ...e, ...data })) })
      }
      for (const [field, newVal] of Object.entries(safe)) {
        scheduleLog(itemId, prev?.item_name, field, prev?.[field], newVal)
      }
    }
  }

  // ── Reorder / move-across-trade ───────────────────────────────────────────────

  async function saveSortBatch(changes) {
    if (blockedFinal()) return
    // Only writes sort_order and optionally trade — never total_cost (GENERATED)
    await Promise.all(changes.map(({ id, sort_order, trade }) => {
      const upd = { sort_order }
      if (trade !== undefined) upd.trade = trade
      return supabase.from('estimate_items').update(upd).eq('id', id)
    }))
  }

  function getGroupSorted(trade) {
    return items
      .filter(i => (i.trade || '') === trade && i.status !== 'removed')
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
  }

  function reorderWithinGroup(trade, fromId, toId) {
    if (blockedFinal()) return
    if (fromId === toId) return
    const group = getGroupSorted(trade)
    const fromIdx = group.findIndex(i => i.id === fromId)
    const toIdx   = group.findIndex(i => i.id === toId)
    if (fromIdx === -1 || toIdx === -1) return
    const reordered = [...group]
    const [moved] = reordered.splice(fromIdx, 1)
    reordered.splice(toIdx, 0, moved)
    const changes = reordered.map((it, i) => ({ id: it.id, sort_order: (i + 1) * 10 }))
    setItems(prev => prev.map(it => { const c = changes.find(ch => ch.id === it.id); return c ? { ...it, sort_order: c.sort_order } : it }))
    saveSortBatch(changes)
  }

  function moveItemInGroup(trade, itemId, direction) {
    if (blockedFinal()) return
    const group = getGroupSorted(trade)
    const idx = group.findIndex(i => i.id === itemId)
    if (idx === -1) return
    const newIdx = idx + direction
    if (newIdx < 0 || newIdx >= group.length) return
    const reordered = [...group]
    const [moved] = reordered.splice(idx, 1)
    reordered.splice(newIdx, 0, moved)
    const changes = reordered.map((it, i) => ({ id: it.id, sort_order: (i + 1) * 10 }))
    setItems(prev => prev.map(it => { const c = changes.find(ch => ch.id === it.id); return c ? { ...it, sort_order: c.sort_order } : it }))
    saveSortBatch(changes)
  }

  async function moveAcrossTrade(itemId, newTrade) {
    if (blockedFinal()) return
    const srcItem = items.find(i => i.id === itemId)
    if (!srcItem) return
    const oldTrade = srcItem.trade || ''
    const destItems = items
      .filter(i => (i.trade || '') === newTrade && i.status !== 'removed' && i.id !== itemId)
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
    const newDestGroup = [...destItems, srcItem]
    const changes = newDestGroup.map((it, i) => ({
      id: it.id, sort_order: (i + 1) * 10,
      ...(it.id === itemId ? { trade: newTrade } : {}),
    }))
    setItems(prev => prev.map(it => {
      const c = changes.find(ch => ch.id === it.id)
      if (!c) return it
      return { ...it, sort_order: c.sort_order, ...(it.id === itemId ? { trade: newTrade } : {}) }
    }))
    await saveSortBatch(changes)
    if (oldTrade !== newTrade) {
      logActivity(supabase, id, { action: 'reorder', field: 'trade', old_value: oldTrade, new_value: newTrade, item_id: itemId, item_name: srcItem.item_name, changed_by: userEmail })
    }
  }

  async function duplicateItem(itemId) {
    if (blockedFinal()) return
    const orig = items.find(i => i.id === itemId)
    if (!orig) return
    const { id: _, created_at: __, inspection_line_items: ___, ...rest } = orig
    const { data: newItem } = await supabase.from('estimate_items').insert({ ...rest, sort_order: maxSort(items)+1, status: 'pending' }).select().single()
    if (newItem) {
      setItems(p => [...p, newItem])
      logActivity(supabase, id, { action: 'add', item_name: orig.item_name, changed_by: userEmail })
    }
  }

  async function removeItem(itemId) {
    if (blockedFinal()) return
    const prevItem = items.find(i => i.id === itemId)
    setItems(p => p.map(i => i.id===itemId ? { ...i, status:'removed' } : i))
    const { error: err } = await supabase.from('estimate_items').update({ status:'removed' }).eq('id', itemId)
    if (err) setItems(p => p.map(i => i.id===itemId ? { ...i, status: prevItem?.status } : i))
    else logActivity(supabase, id, { action: 'remove', item_id: itemId, item_name: prevItem?.item_name, changed_by: userEmail })
  }

  async function restoreItem(itemId) {
    if (blockedFinal()) return
    const prevItem = items.find(i => i.id === itemId)
    setItems(p => p.map(i => i.id===itemId ? { ...i, status:'pending' } : i))
    const { error: err } = await supabase.from('estimate_items').update({ status:'pending' }).eq('id', itemId)
    if (err) setItems(p => p.map(i => i.id===itemId ? { ...i, status:'removed' } : i))
    else logActivity(supabase, id, { action: 'restore', item_id: itemId, item_name: prevItem?.item_name, changed_by: userEmail })
  }

  async function handleSelectMaterial(r) {
    if (blockedFinal()) return
    const price = r ? invPrice(r) : 0
    const { data: newItem } = await supabase.from('estimate_items').insert({
      estimate_id: id, sort_order: maxSort(items)+1,
      trade: r?.trade||'', item_name: r?.item_name||'New item', area: '',
      issue_description: '',
      material_description: r ? `${r.item_name}${r.spec?` · ${r.spec}`:''}${r.size?` · ${r.size}`:''}` : '',
      material_cost: price, labour_description: '', labour_cost: 0,
      qty: 1, cost_type: 'priced', status: 'pending',
    }).select().single()
    if (newItem) { setItems(p => [...p, newItem]); setPinnedId(newItem.id) }
    setRateDrawerOpen(false)
  }

  async function handleSelectLabour(r) {
    if (blockedFinal()) return
    if (!r) return
    const { data: newItem } = await supabase.from('estimate_items').insert({
      estimate_id: id, sort_order: maxSort(items)+1,
      trade: r.trade||'', item_name: r.work_type||'Labour', area: '',
      issue_description: '', material_description: '', material_cost: 0,
      labour_description: `${r.work_type}${r.unit?` · per ${r.unit}`:''}`,
      labour_cost: r.cost_per_unit||0, qty: 1, cost_type: 'priced', status: 'pending',
    }).select().single()
    if (newItem) { setItems(p => [...p, newItem]); setPinnedId(newItem.id) }
    setRateDrawerOpen(false)
  }

  async function saveNotes() {
    if (blockedFinal()) return
    setSavingNotes(true)
    await supabase.from('estimates').update({ notes: notesDraft }).eq('id', id)
    setEstimate(p => ({ ...p, notes: notesDraft }))
    setNotesEditing(false)
    setSavingNotes(false)
  }

  async function handleRegenerate() {
    if (blockedFinal()) return
    if (!window.confirm('Regen: inserts missing items and marks removed ones. Your edits are preserved. Continue?')) return
    setGenerating(true)
    const inspId = estimate?.inspection_id || await resolveInspectionWithData(estimate?.pid)
    if (!inspId) { setGenerating(false); return }
    const result = await reconcileEstimate(inspId, id)
    if (result.error) {
      setSendError(`Regen failed: ${result.error}`)
      setGenerating(false)
      return
    }
    await loadData()
    setGenerating(false)
  }

  function copyLink() {
    const url = estimate?.share_token && !estimate?.link_revoked_at
      ? `${window.location.origin}/e/${estimate.share_token}`
      : `${window.location.origin}/estimate/${id}`
    try {
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(url)
      else { const ta = document.createElement('textarea'); ta.value = url; ta.style.cssText='position:fixed;opacity:0'; document.body.appendChild(ta); ta.focus(); ta.select(); document.execCommand('copy'); document.body.removeChild(ta) }
    } catch { /* ignore clipboard */ }
    setCopied(true); setTimeout(() => setCopied(false), 2200)
  }

  useEffect(() => {
    if (!estimate?.pid) return
    let alive = true
    supabase.rpc('exploratory_for_property', { p_pid: estimate.pid }).then(({ data }) => {
      if (!alive || !data?.linked) return
      const r = data.request, log = r.log, sv = r.last_visit
      const band = log?.capex_band || (sv?.capex != null ? '₹' + Math.round(sv.capex).toLocaleString('en-IN') : null)
      if (band) setExGuess({ band, by: (log?.author || r.assignee || r.stage_inspector || sv?.by || '').split('@')[0], id: r.id })
    })
    return () => { alive = false }
  }, [estimate?.pid])

  const landlordUrl = () => `${window.location.origin}/e/${estimate?.share_token}`
  const pricedTotal = () => items
    .filter(i => !['removed', 'excluded', 'rejected'].includes(i.status) && isCosted(i))
    .reduce((s, i) => s + ((parseFloat(i.material_cost) || 0) + (parseFloat(i.labour_cost) || 0)) * (i.qty || 1), 0)

  async function getAccessCode() {
    const { data, error } = await supabase.rpc('estimate_access_code', { p_estimate_id: id })
    if (error) throw error
    return data
  }

  async function showAccess() {
    setAccessOpen(true)
    if (access?.code) return
    try { const code = await getAccessCode(); setAccess(a => ({ ...a, code })) }
    catch (e) { setAccess(a => ({ ...a, error: e.message })) }
  }

  // What the team forwards to the landlord: link + code, ready to paste.
  function copyForLandlord() {
    const text = `Your Flent estimate for PID ${estimate?.pid}:\n${landlordUrl()}\n\nTo open it, enter your email and this access code: ${access?.code}`
    try { navigator.clipboard.writeText(text) } catch { /* ignore clipboard */ }
    setAccessCopied(true); setTimeout(() => setAccessCopied(false), 2200)
  }

  // The Slack post: property, estimate summary, link and code. Goes to the
  // setup-ops channel through wo-report-notify (staff-only, webhook held server side).
  async function postToSlack(code, version, total) {
    setAccess(a => ({ ...a, code, slack: 'posting' }))
    const pid = estimate?.pid
    const { data: prop } = await supabase.from('properties')
      .select('name, address, flat_no, floor, landlord_name, maps_url').eq('pid', pid).maybeSingle()
    const live = items.filter(i => !['removed', 'excluded', 'rejected'].includes(i.status) && isCosted(i))
    const lineTotal = i => ((parseFloat(i.material_cost) || 0) + (parseFloat(i.labour_cost) || 0)) * (i.qty || 1)
    const priced = live.filter(i => !isActuals(i))
    const actuals = live.filter(i => isActuals(i))
    const byTrade = {}
    live.forEach(i => { const t = i.trade || 'misc'; byTrade[t] = (byTrade[t] || 0) + lineTotal(i) })
    const inr = n => '₹' + Math.round(n).toLocaleString('en-IN')
    const cap = t => t[0].toUpperCase() + t.slice(1)
    const url = landlordUrl()
    const where = [prop?.flat_no && `Flat ${prop.flat_no}`, prop?.floor && `Floor ${prop.floor}`, prop?.address].filter(Boolean).join(', ')
    const trades = Object.entries(byTrade).sort((a, b) => b[1] - a[1])

    // Block Kit card. Plain `text` is still sent: it is the push notification
    // and the fallback for clients that cannot render blocks.
    const text = `Estimate ${version > 1 ? `v${version} ` : ''}ready — PID ${pid}${prop?.name ? ` · ${prop.name}` : ''} · ${inr(total)} · code ${code}`
    const blocks = [
      { type: 'header', text: { type: 'plain_text', text: `Estimate ready · PID ${pid}${version > 1 ? ` · v${version}` : ''}`.slice(0, 150), emoji: true } },
      { type: 'section', text: { type: 'mrkdwn', text: [
          `*${prop?.name || `PID ${pid}`}*`,
          where && `${where}${prop?.maps_url ? `  ·  <${prop.maps_url}|Map>` : ''}`,
          !where && prop?.maps_url && `<${prop.maps_url}|Map>`,
        ].filter(Boolean).join('\n').slice(0, 3000) } },
      { type: 'section', fields: [
          { type: 'mrkdwn', text: `*Total*\n${inr(total)}` },
          { type: 'mrkdwn', text: `*Lines*\n${priced.length} priced${actuals.length ? ` · ${actuals.length} at actuals` : ''}` },
          { type: 'mrkdwn', text: `*Version*\nv${version}` },
        ] },
      ...(trades.length ? [
        { type: 'divider' },
        { type: 'section', text: { type: 'mrkdwn', text: '*By trade*' },
          fields: trades.slice(0, 10).map(([t, v]) => ({ type: 'mrkdwn', text: `${cap(t)}  \`${inr(v)}\`` })) },
      ] : []),
      { type: 'divider' },
      { type: 'section', text: { type: 'mrkdwn', text: '*Share with the landlord*\nCopy the block below and send it as is.' },
        accessory: { type: 'button', text: { type: 'plain_text', text: 'Open estimate' }, url, style: 'primary' } },
      // Link and code in one code block: one tap selects both, and Slack
      // leaves the text exactly as written when it is copied.
      { type: 'section', text: { type: 'mrkdwn', text: '```Your Flent estimate: ' + url + '\nAccess code: ' + code + '```' } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'Anyone opening it enters their email + the code (logged-in Pulse users go straight in). Every approval records the approver’s email.' }] },
    ]
    const { data, error } = await supabase.functions.invoke('wo-report-notify', { body: { text, pid, blocks, channel: 'estimates' } })
    const ok = !error && data?.ok !== false
    setAccess(a => ({ ...a, slack: ok ? 'posted' : (data?.error || error?.message || 'Slack post failed') }))
    if (ok) logActivity(supabase, id, { action: 'slack_posted', new_value: `v${version}`, changed_by: userEmail })
  }

  async function handleSend() {
    if (blockedFinal()) return
    if (sending) return
    if (estimate?.link_revoked_at) { setSendError('The landlord link is off — turn it on before sending'); return }
    setSending(true)
    setSendError(null)

    const liveItems = items.filter(i => i.status !== 'removed')
    if (liveItems.length === 0) {
      setSendError('Nothing to send — estimate has no items.')
      setSending(false)
      return
    }
    const snapTotal = liveItems
      .filter(i => i.status !== 'excluded' && i.status !== 'rejected' && isCosted(i))
      .reduce((s, i) => s + ((parseFloat(i.material_cost)||0) + (parseFloat(i.labour_cost)||0)) * (i.qty||1), 0)
    const nextVersion = (estimate?.current_version || 0) + 1

    function abort(stage, msg) {
      const full = `Send failed [${stage}]: ${msg}`
      console.error('[handleSend]', full, { estimate_id: id, nextVersion, userEmail })
      setSendError(full)
      logActivity(supabase, id, { action: 'send_failed', new_value: full, changed_by: userEmail })
      setSending(false)
    }

    // ── Step 1: create version row ──────────────────────────────────────────────
    const { data: ver, error: vErr } = await supabase
      .from('estimate_versions')
      .insert({ estimate_id: id, version_number: nextVersion, total: snapTotal, status: 'active', created_by: userEmail })
      .select('id').single()

    if (vErr || !ver?.id) {
      abort('version_create', vErr?.message || 'no row returned')
      return
    }

    // ── Step 2: snapshot items ──────────────────────────────────────────────────
    const snapRows = liveItems.map(item => ({
      version_id:           ver.id,
      estimate_item_id:     item.id,
      line_item_id:         item.line_item_id,
      sort_order:           item.sort_order,
      area:                 item.area,
      item_name:            item.item_name,
      trade:                item.trade,
      section_name:         item.section_name || '',
      issue_description:    item.issue_description,
      material_description: item.material_description,
      material_cost:        item.material_cost,
      action:               item.action,
      labour_description:   item.labour_description,
      labour_cost:          item.labour_cost,
      qty:                  item.qty,
      cost_type:            item.cost_type,
      status:               item.status,
      warranty:             item.warranty,
    }))

    const { error: snapErr } = await supabase.from('estimate_version_items').insert(snapRows)
    if (snapErr) {
      await supabase.from('estimate_versions').delete().eq('id', ver.id)
      abort('version_items', snapErr.message)
      return
    }

    // ── Step 3: verify count ────────────────────────────────────────────────────
    const { count: insertedCount, error: countErr } = await supabase
      .from('estimate_version_items')
      .select('id', { count: 'exact', head: true })
      .eq('version_id', ver.id)

    if (countErr || insertedCount !== snapRows.length) {
      await supabase.from('estimate_version_items').delete().eq('version_id', ver.id)
      await supabase.from('estimate_versions').delete().eq('id', ver.id)
      abort('verify', countErr?.message || `expected ${snapRows.length} items, got ${insertedCount}`)
      return
    }

    // ── Step 4: mark prior versions superseded ──────────────────────────────────
    await supabase.from('estimate_versions').update({ status: 'superseded' }).eq('estimate_id', id).neq('id', ver.id)

    // ── Step 5: update estimate — ONLY after both inserts verified ──────────────
    const now = new Date().toISOString()
    // A resend only saves a version now (edits are already live), so an
    // estimate the landlord has viewed or started approving keeps its status.
    const keepStatus = !['draft', 'sent'].includes(estimate?.status || 'draft')
    const { error: estErr } = await supabase
      .from('estimates')
      .update({ current_version: nextVersion, sent_at: now, ...(keepStatus ? {} : { status: 'sent' }) })
      .eq('id', id)

    if (estErr) {
      // Version committed but estimate row not updated — rollback the version
      await supabase.from('estimate_version_items').delete().eq('version_id', ver.id)
      await supabase.from('estimate_versions').delete().eq('id', ver.id)
      abort('estimate_update', estErr.message)
      return
    }

    // ── Step 6: success ─────────────────────────────────────────────────────────
    await supabase.from('estimate_events').insert({ estimate_id: id, event_type: 'sent', actor: userEmail })
    setEstimate(p => ({ ...p, current_version: nextVersion, status: keepStatus ? p.status : 'sent', sent_at: now }))
    logActivity(supabase, id, { action: 'send', old_value: String(snapTotal), new_value: String(nextVersion), changed_by: userEmail })
    setSending(false)

    // ── Step 7: access code + Slack ─────────────────────────────────────────────
    // The send itself has succeeded; a code or Slack failure only shows in the
    // access panel, where it can be retried.
    setAccessOpen(true)
    try {
      const code = await getAccessCode()
      await postToSlack(code, nextVersion, snapTotal)
    } catch (e) {
      setAccess(a => ({ ...a, error: e.message }))
    }
  }

  // Record the landlord's decision on a line (approved / rejected / back to
  // pending). Returns an error message, or null.
  async function decideItem(itemId, decision, note) {
    if (isLocked) return FINAL_MSG
    const { error } = await supabase.rpc('estimate_staff_decide', { p_item_id: itemId, p_decision: decision, p_note: note || null })
    if (error) return error.message
    applyDecisions([itemId], decision, note)
    return null
  }

  // The same decision on every ticked line, in one transaction: if any line
  // fails, none change. Lines that already carry the decision are skipped
  // (see bulkTargets).
  async function decideSelected(decision, note) {
    if (isLocked) return FINAL_MSG
    const targets = bulkTargets(items.filter(i => sel.has(i.id)), decision)
    if (targets.length === 0) return null
    const ids = targets.map(i => i.id)
    const { error } = await supabase.rpc('estimate_staff_decide_many', { p_item_ids: ids, p_decision: decision, p_note: note || null })
    if (error) return error.message
    applyDecisions(ids, decision, note)
    setSel(new Set()); selAnchor.current = null
    const n = ids.length
    const verb = decision === 'approved' ? 'approved' : decision === 'rejected' ? 'rejected' : 'put back to awaiting'
    setBulkFlash(`${n} line${n === 1 ? '' : 's'} ${verb}`)
    return null
  }

  // Mirror a saved decision locally and log it, one activity row per line.
  function applyDecisions(itemIds, decision, note) {
    const now = new Date().toISOString()
    const ids = new Set(itemIds)
    setItems(prev => prev.map(i => !ids.has(i.id) ? i : {
      ...i, status: decision,
      approved_at: decision === 'approved' ? now : null, approved_by_email: decision === 'approved' ? userEmail : null,
      rejected_at: decision === 'rejected' ? now : null, rejected_by_email: decision === 'rejected' ? userEmail : null,
      rejection_note: decision === 'rejected' ? (note || null) : null,
    }))
    for (const it of items) {
      if (!ids.has(it.id)) continue
      logActivity(supabase, id, { action: 'decision', field: 'status', old_value: it.status, new_value: decision, item_id: it.id, item_name: it.item_name, changed_by: userEmail })
    }
  }

  // Turn the landlord link off (the page stops opening for anyone outside
  // Flent and open sessions end) or back on. estimate_set_link logs it.
  async function toggleLink() {
    const open = !!estimate?.link_revoked_at
    const msg = open
      ? 'Turn the landlord link back on? Anyone with the link and the access code can open the estimate again.'
      : 'Turn off the landlord link? The page stops opening for the landlord straight away and anyone already in is signed out. Pulse users can still preview it.'
    if (!window.confirm(msg)) return
    setLinkBusy(true)
    const { error } = await supabase.rpc('estimate_set_link', { p_estimate_id: id, p_open: open })
    setLinkBusy(false)
    if (error) { setSendError(error.message); return }
    const now = new Date().toISOString()
    setEstimate(p => ({ ...p, link_revoked_at: open ? null : now, link_revoked_by: open ? null : userEmail }))
    if (!open) setAccessOpen(false)
    logActivity(supabase, id, { action: open ? 'link_reopened' : 'link_revoked', changed_by: userEmail })
  }

  // Lines still owed a decision: everything live except approved and rejected.
  const undecided = items.filter(i => !['approved', 'rejected', 'removed', 'excluded'].includes(i.status || 'pending') && i.cost_type !== 'nil').length

  // Mark final: one action, the same check as the journey step. It locks the
  // estimate and marks the property's estimate final.
  async function handleLock() {
    if (undecided > 0) { setSendError(`${undecided} item${undecided === 1 ? '' : 's'} still need${undecided === 1 ? 's' : ''} a decision — approve or reject each one first`); return }
    if (!window.confirm('Mark this estimate as final? All editing will be disabled, the landlord will see a read-only view, and the property moves on to setup planning.')) return
    setLocking(true)
    const { error } = await supabase.rpc('estimate_mark_final', { p_estimate_id: id })
    setLocking(false)
    if (error) { setSendError(error.message); return }
    const now = new Date().toISOString()
    setEstimate(p => ({ ...p, locked: true, locked_at: p?.locked_at || now, locked_by: p?.locked_by || userEmail }))
    logActivity(supabase, id, { action: 'lock', changed_by: userEmail })
  }

  // ── Derived ───────────────────────────────────────────────────────────────────

  const [query, setQuery] = useState('')

  // Search across the fields someone would actually recall: what it is, where
  // it is, what was found, what we plan to do, and the trade.
  const needle = query.trim().toLowerCase()
  const statusCounts = useMemo(() => {
    const live = items.filter(i => !['removed', 'excluded'].includes(i.status))
    return {
      all: live.length,
      approved: live.filter(i => i.status === 'approved').length,
      rejected: live.filter(i => i.status === 'rejected').length,
      disputed: live.filter(i => i.status === 'disputed').length,
      pending:  live.filter(i => !['approved', 'rejected', 'disputed'].includes(i.status)).length,
    }
  }, [items])

  // Trade and area come from the data rather than a fixed list — a filter that
  // offers a trade nobody used, or omits one somebody typed, is worse than no
  // filter. Keyed case-insensitively for the same reason the groups are.
  const facets = useMemo(() => {
    const live = items.filter(i => i.status !== 'removed')
    // Blanks get their own option rather than being dropped — an item with no
    // trade is exactly the one you want to find, and skipping it made the
    // counts not add up to the total.
    const tally = (pick, blankLabel) => {
      const m = new Map()
      let blank = 0
      for (const it of live) {
        const raw = (pick(it) || '').trim()
        if (!raw) { blank++; continue }
        const k = raw.toLowerCase()
        if (!m.has(k)) m.set(k, { key: k, label: raw, n: 0 })
        m.get(k).n++
      }
      const out = [...m.values()].sort((a, b) => a.label.localeCompare(b.label))
      if (blank) out.push({ key: FACET_BLANK, label: blankLabel, n: blank })
      return out
    }
    return { trades: tally(i => i.trade, 'Uncategorised'), areas: tally(i => i.area, 'No area') }
  }, [items])

  // One predicate for text and decision, so the count in the find bar and the
  // rows on screen can never disagree.
  const matchesStatus = useCallback((it) => {
    if (statusF === 'all') return true
    if (['removed', 'excluded'].includes(it.status)) return false
    if (statusF === 'pending') return !['approved', 'rejected', 'disputed'].includes(it.status)
    return it.status === statusF
  }, [statusF])

  const matchesFacets = useCallback((it) => {
    const facetMiss = (val, sel) => {
      const v = (val || '').trim().toLowerCase()
      return sel === FACET_BLANK ? v !== '' : v !== sel
    }
    if (tradeF !== 'all' && facetMiss(it.trade, tradeF)) return false
    if (areaF  !== 'all' && facetMiss(it.area,  areaF))  return false

    if (typeF !== 'all') {
      if (typeF === 'needs') { if (!needsPricing(it)) return false }
      else if (uiType(it.cost_type) !== typeF) return false
    }

    if (condF !== 'all') {
      const s = getScore(it)
      if (condF === 'unscored') { if (s != null) return false }
      else if (s == null) return false
      else if (condF === 'replace' && s > 3) return false
      else if (condF === 'repair'  && (s <= 3 || s > 6)) return false
      else if (condF === 'ok'      && s <= 6) return false
    }

    if (flagF !== 'all') {
      const media  = mediaMap[mediaKey(it)] || []
      const photos = media.filter(m => m.type !== 'video' && !/\.(mp4|mov|webm)$/i.test(m.url)).length
      if (flagF === 'nophoto' && photos > 0) return false
      if (flagF === 'noproof') {
        if (itemTot(it) < HIGH_VALUE_VIDEO_THRESHOLD) return false
        if (media.some(m => m.is_proof_video)) return false
      }
      if (flagF === 'query') {
        const ds = disputeMap[it.id]
        if (!(ds?.length > 0 && ds[ds.length - 1].author_type === 'landlord')) return false
      }
    }
    return true
  }, [tradeF, areaF, typeF, condF, flagF, mediaMap, disputeMap])

  const matchesQuery = useCallback((it) => {
    if (!matchesStatus(it)) return false
    if (!matchesFacets(it)) return false
    if (!needle) return true
    return [it.item_name, it.area, it.issue_description, it.action, it.trade]
      .some(f => (f || '').toLowerCase().includes(needle))
  }, [needle, matchesStatus, matchesFacets])

  const activeFilters = [statusF, tradeF, areaF, typeF, condF, flagF].filter(v => v !== 'all').length
  const clearFilters = useCallback(() => {
    setStatusF('all'); setTradeF('all'); setAreaF('all')
    setTypeF('all'); setCondF('all'); setFlagF('all'); setQuery('')
  }, [])

  const totalCount = useMemo(() => items.filter(i => i.status !== 'removed').length, [items])
  const matchCount = useMemo(() => items.filter(i => i.status !== 'removed' && matchesQuery(i)).length, [items, matchesQuery])

  const navigable = useMemo(() =>
    items.filter(i => i.status !== 'removed' && matchesQuery(i)).sort((a,b) => (a.sort_order||0)-(b.sort_order||0))
  , [items, matchesQuery])

  const drawerItem = useMemo(() =>
    pinnedId ? items.find(i => i.id === pinnedId) || null : null
  , [pinnedId, items])

  const drawerIdx = useMemo(() =>
    drawerItem ? navigable.findIndex(i => i.id === drawerItem.id) : -1
  , [drawerItem, navigable])

  // Grouped case-insensitively: "Cleaning" and "cleaning" are one trade, not
  // two half-empty sections. The first spelling seen becomes the group's value,
  // so dragging into it normalises the odd one out rather than preserving it.
  // Line numbers, 1…N down the page: trade by trade, in each trade's order.
  // Counted over every line rather than the filtered ones, so a line keeps its
  // number while you search.
  const slNo = useMemo(() => {
    const groups = {}
    for (const it of items) {
      if (it.status === 'removed') continue
      ;(groups[(it.trade || '').trim().toLowerCase()] ||= []).push(it)
    }
    const out = new Map()
    let n = 0
    for (const rows of Object.values(groups)) for (const it of [...rows].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))) out.set(it.id, ++n)
    return out
  }, [items])

  const tradeGroups = useMemo(() => {
    const map = {}
    for (const item of items.filter(matchesQuery)) {
      const raw = (item.trade || '').trim()
      const key = raw.toLowerCase()
      if (!map[key]) map[key] = { trade: raw, rows: [] }
      map[key].rows.push(item)
    }
    return Object.values(map).map(({ trade, rows }) => ({
      trade,
      rows: [...rows].sort((a,b) => (a.sort_order||0)-(b.sort_order||0)),
      subtotal: rows.filter(i => !['removed','excluded','rejected'].includes(i.status) && isCosted(i)).reduce((s,i) => s+itemTot(i), 0),
    }))
  }, [items, matchesQuery])

  // ── Bulk selection ────────────────────────────────────────────────────────────

  // Tickable lines in the order they sit on screen: trade by trade, skipping
  // collapsed groups and lines that can't take a decision (excluded).
  const selectable = useMemo(() =>
    tradeGroups.filter(g => !collapsed.has(g.trade)).flatMap(g => g.rows).filter(canDecide)
  , [tradeGroups, collapsed])

  // Ticks follow what is on screen. A line that a filter, a search or a
  // collapsed group hides drops out, so a bulk action never touches a line
  // you can't see.
  useEffect(() => {
    setSel(prev => {
      if (prev.size === 0) return prev
      const ok = new Set(isLocked ? [] : selectable.map(i => i.id))
      const next = new Set([...prev].filter(x => ok.has(x)))
      return next.size === prev.size ? prev : next
    })
  }, [selectable, isLocked])

  useEffect(() => {
    if (!bulkFlash) return
    const t = setTimeout(() => setBulkFlash(null), 3500)
    return () => clearTimeout(t)
  }, [bulkFlash])

  // Shift-click ticks (or unticks) everything between the last line clicked
  // and this one.
  function toggleSel(itemId, shift) {
    const anchor = selAnchor.current
    setSel(prev => {
      const next = new Set(prev)
      const on = !prev.has(itemId)
      const a = shift && anchor ? selectable.findIndex(i => i.id === anchor) : -1
      const b = selectable.findIndex(i => i.id === itemId)
      const span = a >= 0 && b >= 0 ? selectable.slice(Math.min(a, b), Math.max(a, b) + 1) : [{ id: itemId }]
      for (const it of span) { if (on) next.add(it.id); else next.delete(it.id) }
      return next
    })
    selAnchor.current = itemId
  }

  function toggleGroupSel(rows) {
    const ids = rows.filter(canDecide).map(i => i.id)
    setSel(prev => {
      const next = new Set(prev)
      const all = ids.length > 0 && ids.every(x => prev.has(x))
      for (const x of ids) { if (all) next.delete(x); else next.add(x) }
      return next
    })
  }

  const selLines = useMemo(() => items.filter(i => sel.has(i.id)), [items, sel])

  const panelOpen = pinnedId !== null

  function navigateDrawer(delta) {
    if (drawerIdx < 0) return
    const next = navigable[drawerIdx + delta]
    if (next) { setPinnedId(next.id); document.getElementById(`row-${next.id}`)?.scrollIntoView({ block:'nearest', behavior:'smooth' }) }
  }

  // ── Keyboard ──────────────────────────────────────────────────────────────────

  useEffect(() => {
    function handle(e) {
      if (['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName) || e.target.isContentEditable) return
      const curIdx = pinnedId ? navigable.findIndex(i => i.id === pinnedId) : -1
      if (e.altKey && e.key === 'ArrowDown') {
        e.preventDefault()
        if (pinnedId) { const it = items.find(i => i.id === pinnedId); if (it) moveItemInGroup(it.trade || '', pinnedId, 1) }
      } else if (e.altKey && e.key === 'ArrowUp') {
        e.preventDefault()
        if (pinnedId) { const it = items.find(i => i.id === pinnedId); if (it) moveItemInGroup(it.trade || '', pinnedId, -1) }
      } else if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault()
        const next = navigable[curIdx+1] || navigable[0]
        if (next) { setPinnedId(next.id); document.getElementById(`row-${next.id}`)?.scrollIntoView({ block:'nearest', behavior:'smooth' }) }
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault()
        const prev = curIdx > 0 ? navigable[curIdx-1] : navigable[navigable.length-1]
        if (prev) { setPinnedId(prev.id); document.getElementById(`row-${prev.id}`)?.scrollIntoView({ block:'nearest', behavior:'smooth' }) }
      } else if (e.key === 'Home') {
        e.preventDefault(); if (navigable[0]) setPinnedId(navigable[0].id)
      } else if (e.key === 'End') {
        e.preventDefault(); const last=navigable[navigable.length-1]; if (last) setPinnedId(last.id)
      } else if (e.key === 'Escape') {
        // Closes the open line first; with none open, clears the ticks.
        e.preventDefault()
        if (pinnedId) setPinnedId(null)
        else setSel(prev => prev.size ? new Set() : prev)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        if (pinnedId) setPinnedId(null)
        else if (navigable[0]) setPinnedId(navigable[0].id)
      } else if (pinnedId && !isLocked) {
        if (e.key === 'p' || e.key === 'P') { e.preventDefault(); updateItem(pinnedId, { cost_type:'priced' }) }
        else if (e.key === 'a' || e.key === 'A') { e.preventDefault(); updateItem(pinnedId, { cost_type:'actuals' }) }
        else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); updateItem(pinnedId, { cost_type:'nil' }) }
        else if (e.key === 'e' || e.key === 'E') {
          e.preventDefault()
          const it = items.find(i => i.id === pinnedId)
          if (it) updateItem(pinnedId, { status: it.status==='excluded' ? 'pending' : 'excluded' })
        }
      }
    }
    document.addEventListener('keydown', handle)
    return () => document.removeEventListener('keydown', handle)
    // updateItem and moveItemInGroup are re-created every render; listing them
    // would rebind the listener on every keystroke. They read current state
    // when invoked, so the closure staleness that matters is isLocked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinnedId, navigable, items, isLocked])

  // ── Pulse new queries ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (Object.keys(disputeMap).length === 0) return
    const openIds = new Set(
      Object.entries(disputeMap)
        .filter(([, ds]) => ds.length > 0 && ds[ds.length - 1].author_type === 'landlord')
        .map(([itemId]) => itemId)
    )
    if (initialQueryIds.current === null) {
      initialQueryIds.current = openIds
      prevDisputeMapRef.current = disputeMap
      return
    }
    const newIds = [...openIds].filter(id => !initialQueryIds.current.has(id) && !prevDisputeMapRef.current[id])
    if (newIds.length > 0) {
      const s = new Set(newIds)
      setPulseIds(p => new Set([...p, ...s]))
      setTimeout(() => setPulseIds(p => { const n = new Set(p); s.forEach(id => n.delete(id)); return n }), 1600)
      newIds.forEach(id => initialQueryIds.current.add(id))
    }
    prevDisputeMapRef.current = disputeMap
  }, [disputeMap])

  // ── Cell renderers ────────────────────────────────────────────────────────────

  function tcell(it) {
    const tot = itemTot(it)
    if (it.status === 'excluded')    return <span className="mut">excl</span>
    if (!isCosted(it))               return <span className="none-cell">₹0</span>
    if (isActuals(it)) return tot > 0
      ? <span className="tot-cell" title="Assumed cost — settled at actuals after the work">₹{fmt(tot)}<span className="act-cell"> · assumed</span></span>
      : <span className="np-cell" title="On actuals — add a ballpark figure">⚠ ballpark</span>
    if (tot > 0) return <span className="tot-cell">₹{fmt(tot)}</span>
    return <span className="np-cell">⚠ price</span>
  }

  function mcell(it) {
    const tot = itemTot(it)
    return isCosted(it) && tot>0 && (it.material_cost||0)>0
      ? <span className="num">₹{fmt(it.material_cost)}</span>
      : <span className="mut">—</span>
  }

  function lcell(it) {
    const tot = itemTot(it)
    return isCosted(it) && tot>0 && (it.labour_cost||0)>0
      ? <span className="num">₹{fmt(it.labour_cost)}</span>
      : <span className="mut">—</span>
  }

  // ── Early returns ─────────────────────────────────────────────────────────────

  if (loading) return <LogoSpinner full />
  if (error)   return <div style={{ minHeight:'100vh',background:'#0c0d11',display:'flex',alignItems:'center',justifyContent:'center',color:'var(--clay)',fontFamily:'var(--mono)',fontSize:13 }}>{error}</div>

  const pid      = estimate?.pid || ''
  const status   = estimate?.status || 'draft'
  const isViewed = status === 'viewed'
  const shareUrl = estimate?.share_token ? `${window.location.origin}/e/${estimate.share_token}` : null
  const linkOff  = !!estimate?.link_revoked_at
  const mrShift  = panelOpen ? 430 : 0

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <div style={{ minHeight:'100vh',background:'var(--bg)',color:'var(--ink)',fontFamily:'var(--sans)',fontSize:13 }} onClick={() => ctxMenu && setCtxMenu(null)}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      {/* Locked banner */}
      {isLocked && (
        <div style={{ background:'rgba(200,150,62,0.12)',borderBottom:'1px solid rgba(200,150,62,0.3)',padding:'8px 20px',fontSize:12,color:'var(--gold)',fontFamily:'var(--mono)',display:'flex',alignItems:'center',gap:8 }}>
          <span>🔒</span>
          <span>Estimate marked final by {estimate.locked_by?.split('@')[0] || 'admin'} — editing is disabled.</span>
        </div>
      )}

      {/* Command bar */}
      <header className="cmd" ref={cmdRef}>
        <div className="l">
          <HomeMark style={{ marginRight: 4 }} />
          <div>
            <div className="ttl">
              PID {pid}
              {inspection?.house_type && <span className="sub"> · {inspection.house_type}</span>}
              <span className="sub"> · v{estimate?.current_version || versionCount}</span>
              {isViewed && <span className="pill viewed" style={{ marginLeft:8 }}>VIEWED</span>}
              {linkOff && <span className="pill" title={`Landlord link turned off${estimate.link_revoked_by ? ` by ${estimate.link_revoked_by.split('@')[0]}` : ''} — internal only`} style={{ marginLeft:8,color:'var(--clay)',borderColor:'rgba(208,112,80,.4)' }}>LINK OFF</span>}
              {status !== 'draft' && !isLocked && !linkOff && <span className="pill" title="The landlord sees your edits as you make them, until the estimate is marked final" style={{ marginLeft:8,background:'rgba(74,222,128,0.12)',color:'var(--good)',border:'1px solid rgba(74,222,128,0.3)' }}>● live</span>}
              {isLocked && <span className="pill" style={{ marginLeft:8,background:'rgba(200,150,62,0.15)',color:'var(--gold)',border:'1px solid rgba(200,150,62,0.3)' }}>FINAL</span>}
            </div>
            {exGuess && (
              <button type="button" onClick={() => navigate(`/explore/${exGuess.id}`)} title="Open the exploratory visit"
                style={{ background:'none',border:'none',padding:0,marginTop:3,cursor:'pointer',fontFamily:'var(--mono)',fontSize:11,color:'var(--muted)',textAlign:'left' }}>
                exploratory guessed <span style={{ color:'#b0645b' }}>{exGuess.band}</span>{exGuess.by ? ` (${exGuess.by})` : ''} · this estimate <span style={{ color:'var(--ink)' }}>₹{Math.round(pricedTotal()).toLocaleString('en-IN')}</span>
              </button>
            )}
          </div>
        </div>
        <div className="acts">
          {!isLocked && <button className="btn ghost tct tct-bare" onClick={handleRegenerate} disabled={generating}>{generating ? 'Regen…' : 'Regen'}</button>}
          <button className="btn ghost tct tct-bare" onClick={() => setNotesEditing(p => !p)}>Notes</button>
          <button className="btn ghost tct tct-bare" onClick={() => { setPinnedId(null); setVersionsOpen(p => !p) }}>Versions</button>
          {shareUrl && <button className="btn ghost tct tct-bare" onClick={() => window.open(shareUrl,'_blank')}>Preview</button>}
          <button className="btn ghost tct tct-bare" onClick={copyLink}>{copied ? 'Copied!' : 'Copy link'}</button>
          {shareUrl && status !== 'draft' && !linkOff && <button className="btn ghost tct tct-bare" onClick={() => accessOpen ? setAccessOpen(false) : showAccess()}>Access code</button>}
          {shareUrl && status !== 'draft' && (
            <button className="btn ghost tct tct-bare" onClick={toggleLink} disabled={linkBusy}
              style={{ color: linkOff ? 'var(--good)' : 'var(--clay)' }}>
              {linkBusy ? '…' : linkOff ? 'Turn link on' : 'Turn link off'}
            </button>
          )}
          {sendError && (
            <span style={{ fontSize:11,color:'#f87171',fontFamily:'var(--mono)',maxWidth:260,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap' }} title={sendError}>
              ⚠ {sendError}
            </span>
          )}
          {!isLocked && (() => {
            const liveCount = items.filter(i => i.status !== 'removed').length
            const isEmpty = liveCount === 0
            return (
              <button className="btn primary tct tct-raised" onClick={handleSend} disabled={sending || isEmpty || linkOff}
                title={isEmpty ? 'Nothing to send — estimate has no items' : linkOff ? 'The landlord link is off — turn it on to send' : undefined}>
                {sending ? 'Sending…' : isEmpty ? 'No items' : status === 'draft' ? 'Send →' : 'Resend →'}
              </button>
            )
          })()}
          {!isLocked && status !== 'draft' && (
            // .tct draws no border, so the old gold outline became a shadow ring.
            // Mark final is irreversible and shouldn't read as a bare-text
            // action sitting next to Notes.
            <button className="btn ghost tct tct-bare" onClick={handleLock} disabled={locking}
              title={undecided > 0 ? `${undecided} item${undecided === 1 ? '' : 's'} still need a decision` : 'Lock the estimate and move the property on to setup planning'}
              style={{ color: undecided > 0 ? 'var(--muted)' : 'var(--gold)' }}>
              {locking ? 'Locking…' : undecided > 0 ? `Mark final · ${undecided} undecided` : 'Mark final'}
            </button>
          )}
        </div>
      </header>

      {/* Landlord access — link, code, Slack status */}
      {accessOpen && shareUrl && !linkOff && (
        <div style={{ display:'flex',flexWrap:'wrap',alignItems:'center',gap:'8px 16px',padding:'10px 20px',background:'var(--panel)',borderBottom:'1px solid var(--line)',fontSize:12,fontFamily:'var(--mono)' }}>
          <span style={{ color:'var(--muted)' }}>LANDLORD ACCESS</span>
          <a href={shareUrl} target="_blank" rel="noreferrer" style={{ color:'var(--ink)',overflowWrap:'anywhere' }}>{shareUrl}</a>
          <span>code <b style={{ letterSpacing:'0.2em',fontSize:14 }}>{access?.code || (access?.error ? '—' : '…')}</b></span>
          {access?.code && <button className="btn ghost tct tct-bare" onClick={copyForLandlord}>{accessCopied ? 'Copied!' : 'Copy link + code'}</button>}
          {access?.slack === 'posting' && <span style={{ color:'var(--muted)' }}>posting to Slack…</span>}
          {access?.slack === 'posted' && <span style={{ color:'var(--good)' }}>✓ posted to Slack</span>}
          {access?.slack && !['posting', 'posted'].includes(access.slack) && (
            <span style={{ color:'#f87171' }}>⚠ {access.slack}
              {' '}<button className="btn ghost tct tct-bare" onClick={() => postToSlack(access.code, estimate?.current_version || 1, pricedTotal())}>Retry</button>
            </span>
          )}
          {access?.code && !access?.slack && <button className="btn ghost tct tct-bare" onClick={() => postToSlack(access.code, estimate?.current_version || 1, pricedTotal())}>Post to Slack</button>}
          {access?.error && <span style={{ color:'#f87171' }}>⚠ {access.error}</span>}
          <span style={{ color:'var(--muted)',flexBasis:'100%' }}>Anyone opening the link enters their email + this code (logged-in Pulse users go straight in); every approval records the email.</span>
          <button className="btn ghost tct tct-bare" style={{ marginLeft:'auto' }} onClick={() => setAccessOpen(false)}>Close</button>
        </div>
      )}

      {/* Shift content when drawer open */}
      <div style={{ marginRight: mrShift, transition:'margin-right .16s' }}>

        {/* Dashboard */}
        {(() => {
          const openQueryCount = Object.values(disputeMap).filter(ds => ds.length > 0 && ds[ds.length - 1].author_type === 'landlord').length
          return <EstimateDashboard items={items} mediaMap={mediaMap} openQueryCount={openQueryCount} estimate={estimate} views={views} />
        })()}

        {/* Notes bar */}
        {notesEditing && (
          <div className="notes-bar">
            <textarea value={notesDraft} onChange={e => setNotesDraft(e.target.value)} placeholder="Notes for this estimate. The landlord sees these on their page while the link is on." rows={3}
              style={{ flex:1,padding:'8px 10px',background:'var(--panel2)',border:'1px solid var(--line)',borderRadius:5,color:'var(--ink2)',fontSize:13,resize:'vertical',outline:'none',fontFamily:'var(--sans)',transition:'border-color .15s' }}
              onFocus={e => e.target.style.borderColor='var(--gold)'} onBlur={e => e.target.style.borderColor='var(--line)'}
            />
            <div style={{ display:'flex',flexDirection:'column',gap:6 }}>
              <button className="btn primary tct tct-raised" onClick={saveNotes} disabled={savingNotes}>{savingNotes ? 'Saving…' : 'Save'}</button>
              <button className="btn ghost tct tct-bare" onClick={() => setNotesEditing(false)}>Cancel</button>
            </div>
          </div>
        )}

        {/* Board */}
        <main className="board">
          <div className="findbar">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.6" />
              <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }}
              placeholder="Find an item — name, area, finding, remedy, trade"
              aria-label="Find an item"
            />
            {needle
              ? <><span className="cnt">{matchCount} of {totalCount}</span>
                  <button className="clr" onClick={() => setQuery('')} aria-label="Clear search">×</button></>
              : <span className="cnt">{totalCount} items</span>}
          </div>

          {/* Every filter on one line. The decision chips and the facet
              selects narrow the same list, so splitting them across two rows
              made them read as two unrelated controls. Counts sit on the
              chips so an empty state is obvious before you click into it. */}
          <div className="fbar">
            {[
              { k:'all',      l:'All',      n:statusCounts.all },
              { k:'approved', l:'Approved', n:statusCounts.approved },
              { k:'rejected', l:'Rejected', n:statusCounts.rejected },
              { k:'disputed', l:'Disputed', n:statusCounts.disputed },
              { k:'pending',  l:'Awaiting', n:statusCounts.pending },
            ].map(f => (
              <button key={f.k} className={`sfbtn tct tct-raised${statusF === f.k ? ' is-on' : ''}`}
                aria-pressed={statusF === f.k}
                onClick={() => setStatusF(f.k)}>
                {f.l} {f.n}
              </button>
            ))}
            <span className="fdiv" aria-hidden="true" />
            <FilterSelect label="Trade" value={tradeF} onChange={setTradeF}
              options={facets.trades} allLabel="All trades" />
            <FilterSelect label="Area" value={areaF} onChange={setAreaF}
              options={facets.areas} allLabel="All areas" />
            <FilterSelect label="Cost" value={typeF} onChange={setTypeF} allLabel="Any cost type"
              options={[
                { key:'priced', label:'Priced' },
                { key:'actual', label:'On actuals' },
                { key:'none',   label:'Nil' },
                { key:'needs',  label:'Needs a cost' },
              ]} />
            <FilterSelect label="Condition" value={condF} onChange={setCondF} allLabel="Any condition"
              options={[
                { key:'replace',  label:'Replace (1–3)' },
                { key:'repair',   label:'Repair (4–6)' },
                { key:'ok',       label:'OK (7–10)' },
                { key:'unscored', label:'Not scored' },
              ]} />
            <FilterSelect label="Flag" value={flagF} onChange={setFlagF} allLabel="No flag"
              options={[
                { key:'nophoto', label:'No photo' },
                { key:'noproof', label:'Missing proof video' },
                { key:'query',   label:'Open query' },
              ]} />
            {activeFilters > 0 && (
              <button className="fclear tct tct-bare" onClick={clearFilters}>
                Clear {activeFilters} filter{activeFilters > 1 ? 's' : ''}
              </button>
            )}
            <span className="fcount">{matchCount} of {totalCount}</span>
          </div>

          {matchCount === 0 && (
            <div className="nores">
              {needle
                ? <>Nothing matches “{query.trim()}”{activeFilters > 0 ? ' with these filters' : ''}.</>
                : <>No item matches these filters.</>}
              {(activeFilters > 0 || needle) && (
                <button className="nores-clr" onClick={clearFilters}>Clear everything</button>
              )}
            </div>
          )}
          {tradeGroups.map(({ trade, rows, subtotal }) => {
            const color = tc(trade)
            const isCollapsed = collapsed.has(trade)
            const visibleRows = rows.filter(r => r.status !== 'removed')

            return (
              <div key={trade || '__unc'} className={`grp ${dragOverTrade === trade ? 'drag-target' : ''}`} style={{ '--trade-col': color }}
                onDragEnter={() => { if (dragRef.current && (dragRef.current.trade || '') !== trade) setDragOverTrade(trade) }}
                onDragOver={e => { if (dragRef.current) e.preventDefault() }}
                onDrop={e => {
                  e.preventDefault()
                  if (!dragRef.current) return
                  const { itemId: fId, trade: sT } = dragRef.current
                  if (sT !== trade) moveAcrossTrade(fId, trade)
                  dragRef.current = null; setDragOverId(null); setDragOverTrade(null)
                }}>
                {/* Group header */}
                <div className="ghead" style={{ borderLeftColor: color }}
                  onClick={() => setCollapsed(p => { const n=new Set(p); n.has(trade)?n.delete(trade):n.add(trade); return n })}>
                  <span className="gt">{isCollapsed ? '▸' : '▾'} {trade || 'Uncategorised'}</span>
                  <span className="gr">
                    {(() => {
                      const approvedInGroup = visibleRows.filter(r => r.status === 'approved').length
                      const openQInGroup = visibleRows.filter(r => {
                        const rds = disputeMap[r.id]
                        return rds?.length > 0 && rds[rds.length - 1].author_type === 'landlord'
                      }).length
                      return (
                        <>
                          <b>{visibleRows.length} items</b> · ₹{fmt(subtotal)}
                          {approvedInGroup > 0 && <span style={{ marginLeft:8,color:'var(--good)' }}>✓ {approvedInGroup}/{visibleRows.length}</span>}
                          {openQInGroup > 0 && <span style={{ marginLeft:8,color:'var(--amber)' }}>↩ {openQInGroup} quer{openQInGroup > 1 ? 'ies' : 'y'}</span>}
                        </>
                      )
                    })()}
                  </span>
                </div>

                {!isCollapsed && (
                  <>
                    {/* Column headers */}
                    <div className="grp-body">
                      <div className="colhead">
                        {(() => {
                          const ids = isLocked ? [] : rows.filter(canDecide).map(r => r.id)
                          const n = ids.filter(x => sel.has(x)).length
                          return ids.length === 0 ? <span /> : (
                            <SelBox checked={n === ids.length} mixed={n > 0 && n < ids.length}
                              label={`Select every ${trade || 'uncategorised'} line`}
                              onToggle={() => toggleGroupSel(rows)} />
                          )
                        })()}
                        <span />
                        <span className="sl">#</span>
                        <span>Cond</span>
                        <span>Area · Item</span>
                        <span>Finding</span>
                        <span>Material</span>
                        <span>Labour</span>
                        <span>Qty</span>
                        <span>Total</span>
                        <span>Type</span>
                        <span>Media</span>
                        <span />
                      </div>

                      {/* Rows */}
                      {rows.map(item => {
                        if (item.status === 'removed') return null
                        const type       = uiType(item.cost_type)
                        const isActive   = item.id === pinnedId
                        const isDim      = type === 'none' || item.status === 'excluded' || item.status === 'rejected'
                        const score      = getScore(item)
                        const ds         = disputeMap[item.id]
                        const hasDispute = ds?.length > 0
                        const lastDs     = hasDispute ? ds[ds.length - 1] : null
                        const qNeedsReply = hasDispute && lastDs?.author_type === 'landlord'
                        const isApproved  = item.status === 'approved'
                        const isQNew      = qNeedsReply && pulseIds.has(item.id)
                        const rowCls   = ['row',
                          isActive ? 'active' : '',
                          isDim ? 'dim' : '',
                          dragOverId === item.id ? 'drag-over' : '',
                          isApproved && hasDispute ? 'q-approved' : '',
                          isApproved && !hasDispute ? 's-approved' : '',
                          item.status === 'disputed' ? 's-disputed' : '',
                          qNeedsReply && !isApproved ? 'q-open' : '',
                          isQNew ? 'q-new' : '',
                          sel.has(item.id) ? 'is-sel' : '',
                        ].filter(Boolean).join(' ')
                        const media    = mediaMap[mediaKey(item)] || []

                        return (
                          <div key={item.id} id={`row-${item.id}`} className={rowCls}
                            onClick={() => { setDrawerInitTab('details'); setPinnedId(p => p===item.id ? null : item.id) }}
                            onDragEnter={e => { if (dragRef.current && dragRef.current.itemId !== item.id) { e.preventDefault(); setDragOverId(item.id) } }}
                            onDragOver={e => { if (dragRef.current) e.preventDefault() }}
                            onDrop={e => {
                              e.preventDefault()
                              if (!dragRef.current || dragRef.current.itemId === item.id) { setDragOverId(null); return }
                              const { itemId: fId, trade: sT } = dragRef.current
                              const dT = item.trade || ''
                              if (sT === dT) reorderWithinGroup(sT, fId, item.id)
                              else moveAcrossTrade(fId, dT)
                              dragRef.current = null; setDragOverId(null); setDragOverTrade(null)
                            }}>
                            {!isLocked && canDecide(item)
                              ? <SelBox checked={sel.has(item.id)} label={`Select ${item.item_name || 'line'}`}
                                  onToggle={shift => toggleSel(item.id, shift)} />
                              : <span />}
                            <div className="hnd" draggable={!needle && !isLocked} style={isLocked ? { visibility:'hidden' } : undefined}
                              onDragStart={e => { e.stopPropagation(); dragRef.current = { itemId: item.id, trade: item.trade || '' }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.id) }}
                              onDragEnd={() => { dragRef.current = null; setDragOverId(null); setDragOverTrade(null) }}>⠿</div>
                            <div className="sl">{slNo.get(item.id)}</div>
                            <div><ScoreChip score={score} /></div>
                            <div className="idn">
                              {/* Approved rides the area line, not the name
                                  line. Sharing 148px with the item name, it
                                  wrapped under long names and sat inline after
                                  short ones, so the column never held a line.
                                  It is also the quiet case — the loud ones
                                  below stay beside the name where they catch
                                  the eye. */}
                              <div className="ar">
                                <span className="ar-area">{item.area || '—'}</span>
                                {item.status === 'approved' && (
                                  <button className="spill spill-approved"
                                    onClick={e => { e.stopPropagation(); setDrawerInitTab(hasDispute ? 'thread' : 'details'); setPinnedId(item.id) }}>
                                    ✓ Approved
                                  </button>
                                )}
                              </div>
                              <div className="it">
                                <span className="itname">{item.item_name || '—'}</span>
                                {item.status === 'disputed' && (
                                  <button className="spill spill-disputed"
                                    onClick={e => { e.stopPropagation(); setDrawerInitTab(hasDispute ? 'thread' : 'details'); setPinnedId(item.id) }}>
                                    ✕ Disputed
                                  </button>
                                )}
                                {item.status === 'excluded' && <span className="spill spill-excluded">excluded</span>}
                                {item.status === 'rejected' && (
                                  <button className="spill spill-disputed" title={item.rejection_note || 'Landlord rejected this line'}
                                    onClick={e => { e.stopPropagation(); setDrawerInitTab('details'); setPinnedId(item.id) }}>
                                    ✕ Rejected
                                  </button>
                                )}
                                {(() => {
                                  if (!hasDispute) return null
                                  const firstReason = ds[0]?.reason_tag
                                  const shortTag = REASON_SHORT[firstReason] || firstReason || 'query'
                                  // The thread chip now says only what the thread
                                  // is doing; the decision is the pill beside it.
                                  if (isApproved && !qNeedsReply) return null
                                  const decided = item.status === 'approved' || item.status === 'disputed'
                                  return (
                                    <button
                                      className={qNeedsReply ? 'qchip qchip-open' : 'qchip qchip-done'}
                                      title={qNeedsReply ? `Query · ${shortTag}` : 'Replied'}
                                      onClick={e => { e.stopPropagation(); setDrawerInitTab('thread'); setPinnedId(item.id) }}
                                    >
                                      {qNeedsReply ? (decided ? '● Query' : `● Query · ${shortTag}`) : '↩ replied'}
                                    </button>
                                  )
                                })()}
                              </div>
                              {isApproved && item.approved_by_email && <ApprovedBy className="apby-phone" email={item.approved_by_email} at={item.approved_at} />}
                            </div>
                            <div className="fnd">
                              <div className="fnd-txt">{item.issue_description}</div>
                              {item.action && <span className="wd">→ {item.action}</span>}
                              {isApproved && item.approved_by_email && <ApprovedBy className="apby-wide" email={item.approved_by_email} at={item.approved_at} />}
                            </div>
                            <div>{mcell(item)}</div>
                            <div>{lcell(item)}</div>
                            <div><span className="num">{item.qty || 1}</span></div>
                            <div>{tcell(item)}</div>
                            <TypeSeg type={type} disabled={isLocked} onSet={t => updateItem(item.id, { cost_type: dbType(t) })} />
                            <MediaCell
                              media={media}
                              onOpen={() => setPinnedId(p => p===item.id ? null : item.id)}
                            />
                            <div>
                              {!isLocked && <button className="kb"
                                onClick={e => {
                                  e.stopPropagation()
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setCtxMenu({ itemId:item.id, status:item.status, trade:item.trade||'', x:rect.right-148, y:rect.bottom+4 })
                                }}>⋯</button>}
                            </div>
                          </div>
                        )
                      })}

                      {/* Add item */}
                      <div className="addrow" onClick={e => { e.stopPropagation(); setRateDrawerOpen(true) }}>+ Add item</div>
                    </div>
                  </>
                )}
              </div>
            )
          })}

          {tradeGroups.length === 0 && (
            <div style={{ padding:'60px 0',textAlign:'center',color:'var(--muted)',fontFamily:'var(--mono)',fontSize:12 }}>
              No items yet.{' '}
              <span style={{ color:'var(--gold)',cursor:'pointer' }} onClick={() => setRateDrawerOpen(true)}>+ Add item</span>
            </div>
          )}

          {!isLocked && (
            <BulkBar
              lines={selLines}
              shownCount={selectable.length}
              onSelectAllShown={() => setSel(new Set(selectable.map(i => i.id)))}
              onClear={() => { setSel(new Set()); selAnchor.current = null }}
              onDecide={decideSelected}
              flash={bulkFlash}
            />
          )}
        </main>
      </div>

      {/* Drawer scrim (mobile) */}
      {panelOpen && <div className="drw-scrim" onClick={() => setPinnedId(null)} />}

      {/* Detail drawer */}
      <aside className={`dwr ${panelOpen ? 'show' : ''}`}>
        {drawerItem && (
          <ItemDrawer
            key={pinnedId}
            key={drawerItem.id}
            item={drawerItem}
            media={mediaMap[mediaKey(drawerItem)] || []}
            allItems={navigable}
            itemIndex={drawerIdx}
            onClose={() => setPinnedId(null)}
            onNavigate={navigateDrawer}
            onUpdate={isLocked ? () => {} : updateItem}
            onAddMedia={isLocked ? () => {} : files => handleAddMedia(drawerItem, files)}
            onAddProofVideo={isLocked ? () => {} : file => handleAddProofVideo(drawerItem, file)}
            onDeleteMedia={isLocked ? () => {} : handleDeleteMedia}
            onReplaceMedia={isLocked ? () => {} : handleReplaceMedia}
            onSetPrimary={isLocked ? () => {} : m => handleSetPrimary(drawerItem, m)}
            onOpenLightbox={idx => setLightbox({ urls:(mediaMap[mediaKey(drawerItem)]||[]).map(m=>m.url), idx })}
            userEmail={userEmail}
            estimateId={id}
            readOnly={isLocked}
            initTab={drawerInitTab}
            disputes={disputeMap[drawerItem.id] || []}
            onDecide={decideItem}
          />
        )}
      </aside>

      {saveError && (
        <div role="alert" style={{ position:'fixed', left:'50%', bottom:'calc(20px + env(safe-area-inset-bottom, 0px))', transform:'translateX(-50%)', zIndex:300, maxWidth:'min(92vw, 640px)', display:'flex', gap:10, alignItems:'center', padding:'10px 12px', borderRadius:10, background:'#3a1f1c', border:'1px solid #b0645b', color:'#f3d6d1', fontFamily:'var(--sans)', fontSize:13, boxShadow:'0 8px 24px rgba(0,0,0,.4)' }}>
          <span style={{ flex:1, lineHeight:1.45 }}>{saveError.text}</span>
          {saveError.retry && <button type="button" onClick={saveError.retry} style={{ minHeight:32, padding:'0 12px', borderRadius:7, border:'1px solid #b0645b', background:'transparent', color:'#f3d6d1', fontWeight:700, cursor:'pointer', whiteSpace:'nowrap' }}>Try again</button>}
          <button type="button" onClick={() => setSaveError(null)} aria-label="Dismiss" style={{ minHeight:32, padding:'0 8px', border:0, background:'transparent', color:'#f3d6d1', cursor:'pointer' }}>✕</button>
        </div>
      )}

      {/* Context menu */}
      {ctxMenu && (
        <>
          <div style={{ position:'fixed',inset:0,zIndex:599 }} onClick={() => setCtxMenu(null)} />
          <div className="ctx-menu" style={{ left:ctxMenu.x, top:ctxMenu.y }}>
            <button className="ctx-item" onClick={() => { duplicateItem(ctxMenu.itemId); setCtxMenu(null) }}>Duplicate</button>
            <button className="ctx-item"
              onClick={() => { const it=items.find(i=>i.id===ctxMenu.itemId); updateItem(ctxMenu.itemId,{status:it?.status==='excluded'?'pending':'excluded'}); setCtxMenu(null) }}
              style={{ color:ctxMenu.status==='excluded'?'var(--ink2)':'var(--muted)' }}>
              {ctxMenu.status === 'excluded' ? 'Restore' : 'Exclude'}
            </button>
            {ctxMenu.status === 'removed'
              ? <button className="ctx-item" style={{ color:'var(--teal)' }} onClick={() => { restoreItem(ctxMenu.itemId); setCtxMenu(null) }}>Restore</button>
              : <button className="ctx-item" style={{ color:'var(--clay)' }} onClick={() => { removeItem(ctxMenu.itemId); setCtxMenu(null) }}>Remove</button>
            }
            {tradeGroups.filter(g => g.trade !== ctxMenu.trade).length > 0 && (
              <>
                <div style={{ padding:'5px 13px 2px',fontSize:9,letterSpacing:'.1em',textTransform:'uppercase',color:'var(--faint)',fontFamily:'var(--mono)',borderTop:'1px solid var(--line)',marginTop:2 }}>Move to trade</div>
                {tradeGroups.filter(g => g.trade !== ctxMenu.trade).map(g => (
                  <button key={g.trade||'__unc'} className="ctx-item" style={{ paddingLeft:20 }}
                    onClick={() => { moveAcrossTrade(ctxMenu.itemId, g.trade); setCtxMenu(null) }}>
                    → {g.trade || 'Uncategorised'}
                  </button>
                ))}
              </>
            )}
          </div>
        </>
      )}

      {/* Rate drawer */}
      <RateDrawer open={rateDrawerOpen} onClose={() => setRateDrawerOpen(false)} onSelectMaterial={handleSelectMaterial} onSelectLabour={handleSelectLabour} />
      <VersionsDrawer open={versionsOpen} onClose={() => setVersionsOpen(false)} estimate={estimate} items={items} isLocked={isLocked} onRestored={loadData} />

      {/* Lightbox */}
      {lightbox && lightbox.urls.length > 0 && (
        <MediaLightbox urls={lightbox.urls} idx={lightbox.idx} onClose={() => setLightbox(null)} />
      )}

      {/* Hint bar */}
      <div className="hint">
        Click row · <kbd>↑</kbd><kbd>↓</kbd> navigate · drag <kbd>⠿</kbd> reorder · <kbd>Alt</kbd>+<kbd>↑↓</kbd> move within group ·{' '}
        <kbd>P</kbd><kbd>A</kbd><kbd>N</kbd> type · <kbd>E</kbd> exclude · <kbd>Esc</kbd> close
      </div>
    </div>
  )
}

// Who approved a line — the landlord (email + code) or someone at Flent
// (their Pulse login). One quiet line under the finding: the decision itself
// is already the green pill and the row's edge.
function ApprovedBy({ email, at, className = '' }) {
  const flent = /@flent\.in$/i.test(email)
  const when = at ? agoShort(at) : ''
  const exact = at ? new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
  return (
    <span className={`apby ${className}`} title={`Approved by ${email}${exact ? ` · ${exact}` : ''}`}>
      <span className={`apby-av${flent ? ' flent' : ''}`}>{email[0]?.toUpperCase()}</span>
      <span className="apby-who">{flent ? 'Flent' : 'Landlord'}</span>
      <span className="apby-em">{flent ? email.replace(/@flent\.in$/i, '') : email}</span>
      {when && <span className="apby-at">{when}</span>}
    </span>
  )
}
function agoShort(ts) {
  const m = Math.round((Date.now() - new Date(ts).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.round(h / 24)
  return d < 30 ? `${d}d ago` : new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

export default function EstimateWorkbench() {
  return (
    <WbErrorBoundary>
      <EstimateWorkbenchInner />
    </WbErrorBoundary>
  )
}
