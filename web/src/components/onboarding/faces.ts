import { useEffect, useState } from 'react'
import { OWN_APPROACH } from '@/lib/persona'
import { dots, type Dot } from '@/lib/portraits'

// The large portrait on the card has a couple of thousand dots and takes a moment to work out.
// That happens in a worker while the reader is still choosing, so the reveal never waits for it.

/** Dots across the card's portrait. */
export const FACE_GRID = 56

const made = new Map<string, readonly Dot[]>()
const asked = new Set<string>()
const waiting = new Set<() => void>()
let worker: Worker | null | undefined

const keyOf = (investor: string, reader: string) => `${investor}|${investor === OWN_APPROACH ? reader : ''}`

function keep(key: string, list: readonly Dot[]) {
  made.set(key, list)
  for (const tell of [...waiting]) tell()
}

function helper(): Worker | null {
  if (worker !== undefined) return worker
  try {
    worker = new Worker(new URL('./portraitWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<{ key: string; flat: Float32Array }>) => {
      const { key, flat } = event.data
      const list: Dot[] = []
      for (let i = 0; i < flat.length; i += 3) list.push({ x: flat[i]!, y: flat[i + 1]!, r: flat[i + 2]! })
      keep(key, list)
    }
    worker.onerror = () => {
      // Without a worker the page does the same sums itself, one portrait at a time, when it is idle.
      worker?.terminate()
      worker = null
      const pending = [...asked].filter((key) => !made.has(key))
      for (const key of pending) {
        const [investor = '', reader = ''] = key.split('|')
        later(() => keep(key, dots(investor, FACE_GRID, { reader })))
      }
    }
  } catch {
    worker = null
  }
  return worker
}

const later = (run: () => void) =>
  typeof requestIdleCallback === 'function' ? requestIdleCallback(run, { timeout: 1500 }) : window.setTimeout(run, 120)

/** Starts working out a portrait if it has not been asked for yet. Safe to call often. */
export function prepareFace(investor: string | null | undefined, reader: string): void {
  if (!investor) return
  const key = keyOf(investor, reader)
  if (asked.has(key)) return
  asked.add(key)
  const w = helper()
  if (w) w.postMessage({ key, investor, reader, grid: FACE_GRID })
  else later(() => keep(key, dots(investor, FACE_GRID, { reader })))
}

/** The portrait's dots if they are ready. */
export const faceNow = (investor: string | null | undefined, reader: string): readonly Dot[] | null =>
  (investor && made.get(keyOf(investor, reader))) || null

/**
 * The dots of an investor's large portrait: null while they are being worked out, and an
 * empty list when there is no investor to draw.
 */
export function useFace(investor: string | null | undefined, reader: string): readonly Dot[] | null {
  const [, refresh] = useState(0)
  useEffect(() => {
    if (!investor || faceNow(investor, reader)) return
    const tell = () => refresh((n) => n + 1)
    waiting.add(tell)
    prepareFace(investor, reader)
    tell()
    return () => {
      waiting.delete(tell)
    }
  }, [investor, reader])
  return investor ? faceNow(investor, reader) : NONE
}

const NONE: readonly Dot[] = []
