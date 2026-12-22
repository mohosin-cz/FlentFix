import { PulseMark } from './PulseJump'

// The page's way home, as a breadcrumb: a quiet "pulse" (tap → Home), a light
// slash, then the page's own name beside it. Used on pages that carry their
// own bar instead of the main nav; going back is the browser's job — trackpad
// swipe, or the back key. `bare` drops the slash (bars with a centred title).
// A tap swells the wordmark — a heartbeat — then goes Home. Hovering it opens
// the way to every other page; all of that lives in PulseJump.
export default function HomeMark({ style, bare = false }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0, ...style }}>
      <PulseMark quiet fontSize={15} markStyle={{ padding: '6px 2px' }} />
      {!bare && <span aria-hidden="true" style={{ color: 'var(--border-dash, #3a3d52)', fontSize: 18, fontWeight: 300, lineHeight: 1 }}>/</span>}
    </span>
  )
}
