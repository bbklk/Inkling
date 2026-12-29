import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useHome } from '@/api/queries'
import { DotPortrait, PortraitCaption, usePortraitName } from '@/components/DotPortrait'
import { investorKey } from '@/lib/persona'
import { dots, type Dot } from '@/lib/portraits'
import { INVESTOR_NAMES, type InvestorKey, type QuoteTopic } from '@/lib/quotes'
import { NUDGE_DELAY_MS, PACES, STAY_MS, testMode, useCompanion, type Pace } from '@/state/companion'
import { useSession } from '@/state/session'
import '@/styles/companion.css'

/**
 * Asks for a saying on `topic` at a moment that matters (a confirmation about to be made,
 * a replay that shows a loss). One appears within about two seconds, unless a saying was
 * shown in the last 45 seconds or the reader has turned sayings off. Safe to call from anywhere.
 */
export function nudge(topic: QuoteTopic): void {
  useCompanion.getState().request(topic)
}

/**
 * The same request as an event on the window, for code that cannot import this module:
 * `window.dispatchEvent(new CustomEvent('inkling:nudge', { detail: 'risk' }))`.
 */
export const NUDGE_EVENT = 'inkling:nudge'

// ── The pointer ─────────────────────────────────────────────────────────────

/**
 * The cursor image, in CSS pixels: a square `BOX` wide whose hotspot sits `TIP` in from the
 * top-left corner, with the portrait `FACE` wide hanging below and to the right. Browsers
 * refuse cursor images over 128 device pixels, so at twice the density the box must stay
 * under 64. The half pixel in `AT` puts every dot's centre on a pixel centre at 1x.
 */
const BOX = 61
const TIP = 7
const FACE = 44
const AT = 16.5
const GRID = 22

const ARROW = [0, 0, 0, 13, 3.5, 10, 5.8, 15, 8, 14, 5.7, 9.2, 10, 9.2] as const

function drawCursor(list: readonly Dot[], scale: number, clickable: boolean, ink: string): string | null {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = Math.round(BOX * scale)
  const g = canvas.getContext('2d')
  if (!g) return null
  g.scale(scale, scale)

  // A paper ground keeps the dots readable over ink buttons and over text.
  const centre = AT + FACE / 2
  g.beginPath()
  g.arc(centre, centre, FACE / 2 + 0.5, 0, Math.PI * 2)
  g.fillStyle = 'rgba(255, 255, 255, 0.95)'
  g.fill()
  g.fillStyle = ink
  for (const d of list) {
    g.beginPath()
    g.arc(AT + d.x * FACE, AT + d.y * FACE, d.r * FACE, 0, Math.PI * 2)
    g.fill()
  }

  g.lineJoin = 'round'
  g.strokeStyle = '#fff'
  if (clickable) {
    // Over something that can be pressed: a dot in a ring, centred on the hotspot.
    g.beginPath()
    g.arc(TIP, TIP, 5, 0, Math.PI * 2)
    g.lineWidth = 3.5
    g.stroke()
    g.strokeStyle = ink
    g.lineWidth = 1.5
    g.stroke()
    g.beginPath()
    g.arc(TIP, TIP, 2.25, 0, Math.PI * 2)
    g.fill()
  } else {
    // Everywhere else: a small arrow whose tip is the hotspot.
    g.beginPath()
    for (let i = 0; i < ARROW.length; i += 2) g[i ? 'lineTo' : 'moveTo'](TIP + ARROW[i]!, TIP + ARROW[i + 1]!)
    g.closePath()
    g.lineWidth = 2.5
    g.stroke()
    g.fill()
  }
  return canvas.toDataURL('image/png')
}

let sets: boolean | null = null
/** Whether `cursor` takes an image set, so a dense screen gets the sharper image. */
function takesSets(): boolean {
  sets ??= typeof CSS !== 'undefined' && CSS.supports('cursor', 'image-set(url("a.png") 1x, url("b.png") 2x) 1 1, auto')
  return sets
}

/** A `cursor` value: the sharp set where understood, then the plain image, then the ordinary cursor. */
function cursorValue(list: readonly Dot[], clickable: boolean, ink: string, ordinary: string): string | null {
  const one = drawCursor(list, 1, clickable, ink)
  const two = drawCursor(list, 2, clickable, ink)
  if (!one || !two) return null
  const spot = `${TIP} ${TIP}`
  const sharp = takesSets() ? `image-set(url("${one}") 1x, url("${two}") 2x) ${spot}, ` : ''
  return `${sharp}url("${one}") ${spot}, ${ordinary}`
}

/**
 * Hands the portrait to the stylesheet as the pointer. The images are drawn once per
 * portrait and set as custom properties on the root element; nothing runs while the
 * pointer moves, so a drag costs nothing.
 */
function usePortraitCursor(on: boolean, investor: string | null, reader: string) {
  useEffect(() => {
    if (!on) return
    const root = document.documentElement
    const ink = getComputedStyle(root).getPropertyValue('--ink').trim() || '#171717'
    const list = dots(investor, GRID, { reader })
    const plain = cursorValue(list, false, ink, 'auto')
    const press = cursorValue(list, true, ink, 'pointer')
    if (!plain || !press) return
    root.style.setProperty('--cmp-cursor', plain)
    root.style.setProperty('--cmp-cursor-point', press)
    root.dataset.cmpCursor = 'on'
    return () => {
      delete root.dataset.cmpCursor
      root.style.removeProperty('--cmp-cursor')
      root.style.removeProperty('--cmp-cursor-point')
    }
  }, [on, investor, reader])
}

const FINE = '(hover: hover) and (pointer: fine)'

function useFinePointer(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(FINE)
      media.addEventListener('change', changed)
      return () => media.removeEventListener('change', changed)
    },
    () => window.matchMedia(FINE).matches,
    () => false,
  )
}

// ── When a saying may appear ────────────────────────────────────────────────

/** A moment that falls while the reader is busy waits until this long after they stop. */
const SETTLE_MS = 3_000
/** With no input for this long the reader is taken to be away, and the wait stops counting. */
const IDLE_MS = 90_000
/** A nudge that could not be shown within this time is dropped: its moment has passed. */
const NUDGE_LIFE_MS = 8_000
const TICK_MS = 250

const between = ([lo, hi]: readonly [number, number]) => lo + Math.random() * (hi - lo)
const firstWait = (pace: Exclude<Pace, 'off'>) => (testMode() ? 1_000 : between(PACES[pace].first))

const NOT_TYPED = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'])
const QUIET_PLACES = '[role="dialog"], [role="alertdialog"], dialog, [aria-modal="true"], .exec-review, [data-companion-quiet]'

/** True while the reader is typing, answering the profile questions, or held by a dialog or the confirm panel. */
function busy(): boolean {
  // The profile questions are where the investor is chosen: no saying interrupts them.
  if (window.location.pathname.startsWith('/onboarding')) return true
  const el = document.activeElement
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  if (el instanceof HTMLInputElement && !NOT_TYPED.has(el.type)) return true
  if (el instanceof HTMLElement && (el.isContentEditable || el.closest(QUIET_PLACES))) return true
  // A part of the page that is waiting on an answer is the one thing moving: nothing else speaks over it.
  // A page that is an instrument in the reader's hands asks for quiet on its main element.
  return document.querySelector('dialog[open], [aria-modal="true"], [aria-busy="true"], main[data-companion-quiet]') !== null
}

// ── Where a saying may sit ───────────────────────────────────────────────

type Side = 'left' | 'right'
const CONTROLS = 'a[href], button, input, select, textarea, summary, label, [role="slider"], [role="button"], [role="tab"], [contenteditable="true"]'
/** The open card: this far in from the corner, at most this wide, about this tall. */
const CARD_INSET = 16
const CARD_WIDE = 500
const CARD_TALL = 200
/** With something to press under both corners, a saying waits this much longer and then takes the emptier one. */
const COVER_PATIENCE_MS = 20_000
const coverPatience = () => (testMode() ? 2_500 : COVER_PATIENCE_MS)

/** How many places under the open card, in one bottom corner, hold something the reader can press. */
function covered(side: Side): number {
  const wide = Math.min(CARD_WIDE, window.innerWidth - 2 * CARD_INSET)
  const x0 = side === 'left' ? CARD_INSET : window.innerWidth - CARD_INSET - wide
  const y1 = window.innerHeight - CARD_INSET
  let count = 0
  for (let y = y1 - CARD_TALL + 12; y < y1; y += 28) {
    for (let x = x0 + 12; x < x0 + wide; x += 36) {
      const under = document.elementsFromPoint(x, y).find((el) => !el.closest('.cmp'))
      if (under?.closest(CONTROLS)) count++
    }
  }
  return count
}

/** The corner for a saying: the left if nothing would be covered, else the right, else whichever covers less. */
function cornerFor(): { side: Side; clear: boolean } {
  const left = covered('left')
  if (left === 0) return { side: 'left', clear: true }
  const right = covered('right')
  return { side: right < left ? 'right' : 'left', clear: right === 0 }
}

interface Refs {
  card: { current: HTMLDivElement | null }
  investor: { current: InvestorKey | null }
  menuOpen: { current: boolean }
}

/**
 * Decides when sayings come and go. One slow timer does all of it and touches React only
 * when a saying appears or leaves; while a pointer is pressed it returns at once.
 */
function useSayings(ready: boolean, refs: Refs) {
  useEffect(() => {
    if (!ready) return
    const start = performance.now()
    const first = useCompanion.getState().prefs.pace
    const s = {
      pace: first,
      /** Active time left before the next saying. */
      wait: first === 'off' ? 0 : firstWait(first),
      /** The saying on show and how much longer it stays. */
      shown: null as string | null,
      stay: 0,
      /** The store's `shownAt` as last seen here: a change means a saying has appeared since. */
      latest: useCompanion.getState().shownAt,
      pressed: false,
      /** When the reader was last busy, and last did anything at all. */
      busyAt: -Infinity,
      activeAt: start,
      last: start,
    }

    const tick = () => {
      const now = performance.now()
      const dt = Math.min(now - s.last, 1_000)
      s.last = now
      if (s.pressed) { s.busyAt = now; return }

      const store = useCompanion.getState()
      const pace = store.prefs.pace
      const showing = store.quote

      // Any saying, however it came and however briefly it stayed, starts the wait for the next one,
      // and the wait starts again when it leaves.
      if (store.shownAt !== s.latest || (!showing && s.shown)) {
        s.latest = store.shownAt
        if (!showing) s.shown = null
        if (pace !== 'off') s.wait = between(PACES[pace].gap)
      }
      // A change of pace is checked last, so turning sayings on always brings the first one soon.
      if (pace !== s.pace) {
        if (pace !== 'off') s.wait = s.pace === 'off' ? firstWait(pace) : between(PACES[pace].gap)
        s.pace = pace
      }

      if (showing) {
        if (s.shown !== showing.id) { s.shown = showing.id; s.stay = STAY_MS }
        const card = refs.card.current
        const held = card !== null && (card.matches(':hover') || card.contains(document.activeElement))
        if (!held) s.stay -= dt
        if (s.stay <= 0) store.close()
        return
      }

      const hidden = document.visibilityState === 'hidden'
      if (store.ask) {
        const age = Date.now() - store.ask.at
        // While the settings are open the nudge waits; if they stay open its moment passes.
        if (age > NUDGE_LIFE_MS) store.settle()
        else if (!hidden && !refs.menuOpen.current && age >= NUDGE_DELAY_MS && !store.say(refs.investor.current, store.ask.topic)) store.settle()
        return
      }

      if (pace === 'off') return
      if (hidden) { s.busyAt = now; return }
      if (now - s.activeAt < IDLE_MS) s.wait -= dt
      if (s.wait > 0) return
      if (refs.menuOpen.current || busy()) { s.busyAt = now; return }
      if (now - s.busyAt < SETTLE_MS) return
      if (s.wait > -coverPatience() && !cornerFor().clear) return
      store.say(refs.investor.current)
    }

    const down = () => { s.pressed = true; s.activeAt = performance.now() }
    const up = () => { s.pressed = false; s.busyAt = s.activeAt = performance.now() }
    const move = (e: PointerEvent) => {
      s.activeAt = performance.now()
      // A release that happened outside the window never arrives: notice it on the next move.
      if (s.pressed && e.buttons === 0) s.pressed = false
    }
    const stir = () => { s.activeAt = performance.now() }

    const quiet = { capture: true, passive: true } as const
    window.addEventListener('pointerdown', down, quiet)
    window.addEventListener('pointerup', up, quiet)
    window.addEventListener('pointercancel', up, quiet)
    window.addEventListener('pointermove', move, quiet)
    window.addEventListener('keydown', stir, quiet)
    window.addEventListener('wheel', stir, quiet)
    const timer = window.setInterval(tick, TICK_MS)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pointerdown', down, quiet)
      window.removeEventListener('pointerup', up, quiet)
      window.removeEventListener('pointercancel', up, quiet)
      window.removeEventListener('pointermove', move, quiet)
      window.removeEventListener('keydown', stir, quiet)
      window.removeEventListener('wheel', stir, quiet)
    }
  }, [ready, refs])
}

// ── What the reader sees ────────────────────────────────────────────────────

const PACE_CHOICES: readonly { value: Pace; label: string }[] = [
  { value: 'often', label: 'Often' },
  { value: 'sometimes', label: 'Sometimes' },
  { value: 'off', label: 'Off' },
]

/**
 * The reader's chosen investor as a companion: the portrait as the pointer, a saying now
 * and then, and one corner control to turn either off. Mount once inside the signed-in shell.
 * It needs a mouse or trackpad; on a touch device it shows nothing.
 */
export function Companion() {
  const fine = useFinePointer()
  const username = useSession((s) => s.user?.username ?? null)
  if (!fine || !username) return null
  return <Present username={username} />
}

function Present({ username }: { username: string }) {
  const home = useHome()
  const stored = home.data?.profile?.investor
  const investor = typeof stored === 'string' && stored.trim() ? stored.trim() : null
  const key = investorKey(investor)
  const named = usePortraitName(investor)
  const profileKnown = home.data != null

  const loaded = useCompanion((s) => s.username === username)
  const prefs = useCompanion((s) => s.prefs)
  const quote = useCompanion((s) => s.quote)
  const [menuOpen, setMenuOpen] = useState(false)
  // A saying opens in the corner where it covers nothing the reader can press.
  const [side, setSide] = useState<Side>('left')
  const saying = quote?.id
  useLayoutEffect(() => {
    setSide(saying ? cornerFor().side : 'left')
  }, [saying])

  const root = useRef<HTMLElement | null>(null)
  const face = useRef<HTMLButtonElement | null>(null)
  const [refs] = useState<Refs>(() => ({ card: { current: null }, investor: { current: null }, menuOpen: { current: false } }))
  useEffect(() => {
    refs.investor.current = key
    refs.menuOpen.current = menuOpen
  }, [refs, key, menuOpen])

  useEffect(() => {
    const onNudge = (event: Event) => {
      const topic = (event as CustomEvent<unknown>).detail
      if (typeof topic === 'string') nudge(topic as QuoteTopic)
    }
    window.addEventListener(NUDGE_EVENT, onNudge)
    return () => window.removeEventListener(NUDGE_EVENT, onNudge)
  }, [])

  useEffect(() => {
    useCompanion.getState().load(username)
    return () => useCompanion.getState().load(null)
  }, [username])

  const ready = loaded && profileKnown
  usePortraitCursor(ready && prefs.cursor && investor !== null, investor, username)
  useSayings(ready, refs)

  const focusFace = () => face.current?.focus({ preventScroll: true })

  /** Closes the saying. If the keyboard was inside it, focus goes to the corner control instead of nowhere. */
  const dismiss = () => {
    const inside = refs.card.current?.contains(document.activeElement) ?? false
    useCompanion.getState().close()
    if (inside) focusFace()
  }

  useEffect(() => {
    if (!quote && !menuOpen) return
    const onKey = (e: KeyboardEvent) => {
      // Escape that another control has already used (a field cancelling an edit) is left to it.
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (menuOpen) {
        setMenuOpen(false)
        if (root.current?.contains(document.activeElement)) focusFace()
      } else {
        dismiss()
      }
    }
    const onPress = (e: PointerEvent) => {
      if (menuOpen && e.target instanceof Node && !root.current?.contains(e.target)) setMenuOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPress)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPress)
    }
    // `dismiss` and `focusFace` only read refs and the store, so the latest render's copies behave the same.
  }, [quote, menuOpen])

  if (!ready) return null

  const who = key ? INVESTOR_NAMES[key] : null
  // The method's name goes with a listed investor; a reader with their own approach hears from all seven.
  const lens = key ? named?.lens ?? null : null
  const said = quote ? INVESTOR_NAMES[quote.investor] : null
  const cited = quote ? (quote.source.includes(String(quote.year)) ? quote.source : `${quote.source}, ${quote.year}`) : ''

  const toggleMenu = () => {
    if (!menuOpen) useCompanion.getState().close()
    setMenuOpen(!menuOpen)
  }
  const hearOne = () => {
    setMenuOpen(false)
    useCompanion.getState().say(key)
    focusFace()
  }

  return (
    <aside className="cmp" ref={root} aria-label="Words from investors" data-open={quote ? '' : undefined} data-side={quote ? side : undefined}>
      <div className="cmp-card" ref={refs.card} data-open={quote ? '' : undefined} data-quote={quote?.id}>
        {/* Always in the page, so a screen reader hears each saying once, when it arrives. */}
        <div className="cmp-say" role="status" aria-live="polite">
          {quote && (
            <>
              <blockquote className="cmp-quote">{quote.text}</blockquote>
              <p className="cmp-by">
                <b>{said}</b>
                <span>
                  {quote.url ? <a href={quote.url} target="_blank" rel="noreferrer noopener">{cited}</a> : cited}
                </span>
              </p>
            </>
          )}
        </div>
        {quote && (
          <>
            <button type="button" className="cmp-more" onClick={() => useCompanion.getState().say(key)}>Another</button>
            <button type="button" className="cmp-close" aria-label="Close" onClick={dismiss}>
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M2 2l10 10M12 2L2 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </>
        )}
      </div>

      <button
        type="button"
        className="cmp-face"
        ref={face}
        aria-label="Sayings and cursor settings"
        aria-expanded={menuOpen}
        aria-controls="cmp-menu"
        onClick={toggleMenu}
      >
        <DotPortrait investor={quote ? quote.investor : investor} reader={username} size={quote ? 56 : 36} />
      </button>
      {/* The portrait is never left to be guessed: its name sits under it. */}
      <PortraitCaption investor={quote ? quote.investor : investor} short={!quote} className={quote ? 'cmp-name open' : 'cmp-name'} />

      {menuOpen && (
        <div className="cmp-menu" id="cmp-menu" role="group" aria-label="Sayings and cursor">
          <p className="cmp-who">
            {who ? `Words from ${who}` : 'Words from seven investors'}
            {lens && <span>{lens}</span>}
          </p>
          <button type="button" className="btn line small" onClick={hearOne}>Hear one now</button>
          <fieldset>
            <legend>How often a saying appears</legend>
            <div className="cmp-paces">
              {PACE_CHOICES.map((c) => (
                <label key={c.value} className="cmp-pace">
                  <input
                    type="radio"
                    name="cmp-pace"
                    value={c.value}
                    checked={prefs.pace === c.value}
                    onChange={() => useCompanion.getState().setPrefs({ pace: c.value })}
                  />
                  <span>{c.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="cmp-check">
            <input type="checkbox" checked={prefs.cursor} onChange={(e) => useCompanion.getState().setPrefs({ cursor: e.target.checked })} />
            <span>Portrait cursor</span>
          </label>
          <p className="cmp-note">Words from public letters, books and talks. The people quoted have no connection to Inkling.</p>
        </div>
      )}
    </aside>
  )
}
