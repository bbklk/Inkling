import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useFrame } from '@/components/Line'
import { Spring } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'

export interface LayerTab { id: string; label: string }

/**
 * The tabs of what has been put away. They stand on the edge of the stage like index tabs on
 * paper, one per layer, and each brings its layer forward or puts it back.
 */
export function LayerTabs({ tabs, open, sheet, onToggle }: { tabs: readonly LayerTab[]; open: string | null; sheet: string; onToggle: (id: string, from: HTMLElement) => void }) {
  return (
    <nav className="studio-tabs" aria-label="Put away until you ask for it">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className="studio-tab"
          data-tab={tab.id}
          aria-expanded={open === tab.id}
          aria-controls={sheet}
          onClick={(e) => onToggle(tab.id, e.currentTarget)}
        >
          <span>{tab.label}</span>
        </button>
      ))}
    </nav>
  )
}

export interface SheetProps {
  id: string
  /** Which layer is forward, or null when all are put away. */
  open: string | null
  /** What the layer that is forward is called. */
  name: string
  onClose: () => void
  children: ReactNode
}

/**
 * The sheet a layer lies on. It comes forward over the right third of the stage on a spring and
 * goes back the same way; a second layer asked for while one is out lands on top of it. Escape
 * puts it away. Everything on it stays in the page while it is away, only out of sight and out
 * of reach, so nothing is lost by putting it down.
 */
export function Sheet({ id, open, name, onClose, children }: SheetProps) {
  const el = useRef<HTMLDivElement>(null)
  const still = useReducedMotion()
  const spring = useRef(new Spring(0, { stiffness: 250, damping: 24 }))
  const was = useRef<string | null>(null)
  const [moving, setMoving] = useState(false)

  const paint = () => {
    const s = spring.current
    if (!el.current) return
    el.current.style.setProperty('--out', Math.max(0, s.value).toFixed(4))
    el.current.style.visibility = s.value < 0.004 && s.target === 0 ? 'hidden' : 'visible'
  }

  useLayoutEffect(() => {
    const s = spring.current
    const before = was.current
    was.current = open
    if (still) { s.set(open ? 1 : 0); paint(); setMoving(false); return }
    s.target = open ? 1 : 0
    // One sheet at a time: the next one does not slide in from the edge again, it drops onto the last.
    if (open && before && before !== open) { s.value = 0.9; s.velocity = 0 }
    paint()
    setMoving(true)
  }, [open, still])

  useFrame((dt) => {
    const s = spring.current
    s.step(dt)
    if (s.resting) { s.set(s.target); setMoving(false) }
    paint()
  }, moving)

  // The reader lands in the sheet they asked for.
  useEffect(() => {
    if (open) el.current?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // A field outside the sheet that is being typed in keeps its own Escape.
      const target = e.target as HTMLElement | null
      if (target && !el.current?.contains(target) && target.matches('input, select, textarea')) return
      onClose()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [open, onClose])

  return (
    <div className="studio-sheet" id={id} ref={el} role="region" aria-label={name} tabIndex={-1} data-layer={open ?? undefined} style={{ visibility: 'hidden' }}>
      <button type="button" className="studio-sheet-away" onClick={onClose}>Put it away <kbd>Esc</kbd></button>
      {children}
    </div>
  )
}

/** A small panel that opens under its button and closes when the reader goes elsewhere. */
export function Popover({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setOpen(false)
      root.current?.querySelector('button')?.focus()
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('focusin', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('focusin', away)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <span className={`studio-pop${className ? ` ${className}` : ''}`} ref={root}>
      <button type="button" className="studio-pop-button" aria-expanded={open} onClick={() => setOpen(!open)}>{label}</button>
      <span className="studio-pop-panel" hidden={!open}>{children}</span>
    </span>
  )
}
