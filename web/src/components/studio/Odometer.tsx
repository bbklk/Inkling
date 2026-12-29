import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { counterCells } from '@/lib/replay'

export interface OdometerHandle {
  /** Show a text. Digits roll to their new value; every other character simply changes. */
  show(text: string): void
}

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']
/** Characters that take less room than a digit, so a figure reads as a figure and not as a grid. */
const NARROW = new Set([',', '.', ':', ' ', '-'])

/**
 * A counter with a fixed number of windows. Behind each window is a column of the ten digits,
 * and showing a digit is sliding that column: one transform per window, nothing laid out again.
 * It is written to directly, because it follows the playhead many times a second. What it shows
 * is said in words elsewhere, so it is hidden from assistive technology.
 */
export const Odometer = forwardRef<OdometerHandle, { width: number; text: string; className?: string }>(function Odometer({ width, text, className }, ref) {
  const root = useRef<HTMLSpanElement>(null)
  const shown = useRef<string[]>([])

  const show = (next: string) => {
    const el = root.current
    if (!el) return
    const cells = counterCells(next, width)
    for (let i = 0; i < width; i++) {
      const cell = cells[i]!
      const key = cell.digit === null ? `c${cell.char}` : `d${cell.digit}`
      if (shown.current[i] === key) continue
      shown.current[i] = key
      const box = el.children[i] as HTMLElement
      const column = box.firstElementChild as HTMLElement
      const other = box.lastElementChild as HTMLElement
      if (cell.digit === null) {
        box.dataset.kind = cell.char === '' ? 'blank' : NARROW.has(cell.char) ? 'narrow' : 'char'
        other.textContent = cell.char
      } else {
        box.dataset.kind = 'digit'
        column.style.transform = `translateY(${-cell.digit * 10}%)`
      }
    }
  }

  useImperativeHandle(ref, () => ({ show }), [width])
  // A different number of windows is a different counter: everything is written again.
  useLayoutEffect(() => { shown.current = []; show(text) }, [width, text])

  return (
    <span className={`studio-odo num${className ? ` ${className}` : ''}`} ref={root} aria-hidden="true">
      {Array.from({ length: width }, (_, i) => (
        <span key={i} className="studio-odo-cell" data-kind="blank">
          <span className="studio-odo-column">{DIGITS.map((d) => <i key={d}>{d}</i>)}</span>
          <span className="studio-odo-char" />
        </span>
      ))}
    </span>
  )
})
