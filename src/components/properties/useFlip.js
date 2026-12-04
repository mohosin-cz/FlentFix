import { useLayoutEffect, useRef } from 'react'

// When rows reorder, each one glides from where it was to where it is now
// instead of jumping (FLIP). Rows are found by [data-flip] inside the
// container; `order` is any string that changes when the order does.
export function useFlip(containerRef, order) {
  const last = useRef(new Map())
  useLayoutEffect(() => {
    const host = containerRef.current
    if (!host) return
    const els = [...host.querySelectorAll('[data-flip]')]
    const prev = last.current
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const next = new Map()
    for (const el of els) {
      const key = el.getAttribute('data-flip')
      const top = el.getBoundingClientRect().top + window.scrollY
      next.set(key, top)
      if (reduce || !prev.size) continue
      const was = prev.get(key)
      if (was == null) { el.classList.remove('pl-enter'); void el.offsetWidth; el.classList.add('pl-enter'); continue }
      const dy = was - top
      if (Math.abs(dy) < 1) continue
      el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }],
        { duration: Math.min(950, 400 + Math.abs(dy) * 0.4), easing: 'cubic-bezier(.2,.8,.2,1)' })
    }
    last.current = next
  }, [containerRef, order])
}
