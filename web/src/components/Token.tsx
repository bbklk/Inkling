import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

export interface NumberTokenProps {
  value: number
  min: number
  max: number
  step: number
  /** How much the value moves per pixel of horizontal drag. */
  perPx?: number
  format: (value: number) => string
  label: string
  /** Fires on every change while the pointer is down or a key repeats. */
  onLive?: (value: number) => void
  /** Fires once the reader lets go, stops pressing keys, or confirms a typed value. */
  onCommit: (value: number) => void
  disabled?: boolean
}

const decimals = (step: number) => (String(step).split('.')[1] ?? '').length

/**
 * A number inside a sentence that slides. Drag sideways, use the arrow keys, or tap
 * and type. Vertical swipes are left to the page so the word never traps scrolling.
 */
export function NumberToken({ value, min, max, step, perPx, format, label, onLive, onCommit, disabled }: NumberTokenProps) {
  const [draft, setDraft] = useState<number | null>(null)
  const [typed, setTyped] = useState<string | null>(null)
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null)
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null)
  const shown = draft ?? value
  const speed = perPx ?? (max - min) / 260

  useEffect(() => () => { if (settle.current) clearTimeout(settle.current) }, [])
  // A new committed value from the server replaces any local draft.
  useEffect(() => { if (!drag.current && !settle.current) setDraft(null) }, [value])

  const snap = (v: number) => Number(Math.min(max, Math.max(min, Math.round(v / step) * step)).toFixed(decimals(step)))

  const live = (v: number) => { setDraft(v); onLive?.(v) }
  const commit = (v: number) => {
    if (settle.current) { clearTimeout(settle.current); settle.current = null }
    setDraft(v)
    if (v !== value) onCommit(v)
    else setDraft(null)
  }

  const down = (e: PointerEvent<HTMLSpanElement>) => {
    if (disabled || typed !== null || e.button > 0) return
    drag.current = { x: e.clientX, start: shown, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: PointerEvent<HTMLSpanElement>) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    if (!d.moved && Math.abs(dx) < 4) return
    d.moved = true
    const next = snap(d.start + dx * speed)
    if (next !== shown) live(next)
  }
  const up = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    if (d.moved) commit(draft ?? value)
    else if (!disabled) setTyped(String(shown))
  }
  const cancel = () => {
    // The browser claimed the gesture for scrolling: put the number back.
    const d = drag.current
    drag.current = null
    if (d?.moved) { setDraft(null); onLive?.(value) }
  }

  const key = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (disabled || typed !== null) return
    const big = e.shiftKey ? 10 : 1
    const delta = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step }[e.key]
    if (delta !== undefined) {
      e.preventDefault()
      const next = snap(shown + delta * big)
      live(next)
      if (settle.current) clearTimeout(settle.current)
      settle.current = setTimeout(() => { settle.current = null; commit(next) }, 550)
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      commit(e.key === 'Home' ? min : max)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      setTyped(String(shown))
    } else if (/^[0-9.]$/.test(e.key)) {
      e.preventDefault()
      setTyped(e.key)
    }
  }

  const finishTyping = (apply: boolean) => {
    const parsed = Number((typed ?? '').replace(/[^0-9.]/g, ''))
    setTyped(null)
    if (apply && Number.isFinite(parsed) && typed !== '') commit(snap(parsed))
  }

  if (typed !== null) {
    return (
      <span className="tok live num">
        <input
          className="edit num"
          autoFocus
          inputMode="decimal"
          aria-label={label}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={() => finishTyping(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); finishTyping(true) }
            if (e.key === 'Escape') { e.preventDefault(); finishTyping(false) }
          }}
        />
      </span>
    )
  }

  return (
    <span
      className={`tok drag num${draft !== null ? ' live' : ''}`}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-valuetext={format(shown)}
      aria-disabled={disabled || undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onKeyDown={key}
    >
      {format(shown)}
    </span>
  )
}

export interface ChoiceTokenProps<T extends string> {
  value: T
  options: readonly { value: T; label: string; disabled?: boolean }[]
  label: string
  onChange: (value: T) => void
  display?: ReactNode
  disabled?: boolean
}

/** A word that opens the platform's own picker: reliable with a keyboard, a screen reader and a thumb. */
export function ChoiceToken<T extends string>({ value, options, label, onChange, display, disabled }: ChoiceTokenProps<T>) {
  const current = options.find((o) => o.value === value)
  if (options.length < 2 || disabled) return <span className="tok fixed">{display ?? current?.label ?? value}</span>
  return (
    <span className="tok pick">
      {display ?? current?.label ?? value}
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>
        ))}
      </select>
    </span>
  )
}
