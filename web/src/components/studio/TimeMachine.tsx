import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useFrame } from '@/components/Line'
import { Odometer, type OdometerHandle } from '@/components/studio/Odometer'
import { Wheel, type WheelHandle } from '@/components/studio/Wheel'
import { useReducedMotion } from '@/lib/motion'
import { Jog, RANGES, tapeOf, type Playhead } from '@/lib/replay'

/** What the counter reads at one bar. Every figure is already text. */
export interface Reading { moment: string; price: string; result: string; tone: 'gain' | 'loss' | 'flat' }

export interface MachineHandle {
  /** The line itself is being dragged along: put the playhead here. `done` lets the wheel drop into its notch. */
  scrub(pos: number, done: boolean): void
  /** Go to a bar, the wheel turning there. */
  travel(pos: number): void
  /** Run the whole window from its first bar. */
  playFromStart(): void
  /** Let a running replay come to rest where it is. Nothing happens when it is not running. */
  stop(): void
}

export interface TimeMachineProps {
  /** The bars of the replay on screen. Only their times are used here. */
  bars: readonly { time: number }[]
  /** The bar each replayed trade happened on, in order. */
  tradeBars: readonly number[]
  head: Playhead
  read: (index: number) => Reading
  /** Windows each figure needs at its widest in this run, so the counter never changes shape. */
  widths: { moment: number; price: number; result: number }
  symbol: string
  /** The moment at a bar, in words, for the wheel's own description. */
  say: (index: number) => string
  /** Goes to the deepest loss of the run, or says why there is none to go to. */
  deepest: { go: () => void } | { why: string }
  /** The figures are of an older rule: the keys that go to trades wait for the new replay. */
  stale: boolean
  days: number
  /** Null for a frozen replay: its window is part of the record and cannot be changed. */
  onDays: ((days: number) => void) | null
  /** The playhead has come to rest on a bar. */
  onRest: (index: number) => void
  /** The reader has put a hand on the machine. */
  onHand: () => void
}

/** Seconds the whole window takes at full speed. */
const FULL_PLAY = 24
/** A little longer than a digit takes to roll into place. */
const ROLL_MS = 190

/**
 * The time machine: a jog wheel with weight, a counter that reads the moment under the playhead,
 * and transport keys that stay down while they are engaged. It owns where the playhead is and
 * publishes it; the line, its trade marks and the result that rides on it follow.
 */
export const TimeMachine = forwardRef<MachineHandle, TimeMachineProps>(function TimeMachine(props, ref) {
  const { bars, tradeBars, head, read, widths, symbol, say, deepest, stale, days, onDays, onRest, onHand } = props
  const still = useReducedMotion()
  const tape = useMemo(() => tapeOf(bars), [bars])
  const times = useMemo(() => bars.map((b) => b.time), [bars])
  const jog = useMemo(() => new Jog(tape), [tape])
  const wheel = useRef<WheelHandle>(null)
  const moment = useRef<OdometerHandle>(null)
  const price = useRef<OdometerHandle>(null)
  const result = useRef<OdometerHandle>(null)
  const resultRow = useRef<HTMLParagraphElement>(null)

  const [turning, setTurning] = useState(false)
  const [playing, setPlaying] = useState<0 | 1 | -1>(0)
  const [half, setHalf] = useState(false)
  /** The bar the playhead last rested on. */
  const [at, setAt] = useState(jog.max)
  const latest = useRef({ read, onRest, onHand, playing, half })
  latest.current = { read, onRest, onHand, playing, half }

  // ── What follows the playhead ─────────────────────────────────────────────
  const counted = useRef(-1)
  const counter = useRef<HTMLDivElement>(null)
  const changed = useRef(0)
  const count = useCallback((pos: number) => {
    // Between two bars the counter still reads the earlier one: nothing is shown before it was known.
    const index = Math.min(jog.max, Math.max(0, Math.floor(pos + 1e-6)))
    if (index === counted.current) return
    // A digit rolls only when it has the time to arrive. While the wheel turns faster than that the
    // digits change at once, so the counter never shows a figure that is half one bar and half another.
    const now = performance.now()
    const hurried = counted.current < 0 || Math.abs(index - counted.current) > 1 || now - changed.current < ROLL_MS
    changed.current = now
    if (counter.current) {
      if (hurried) counter.current.dataset.fast = ''
      else delete counter.current.dataset.fast
    }
    counted.current = index
    const r = latest.current.read(index)
    moment.current?.show(r.moment)
    price.current?.show(r.price)
    result.current?.show(r.result)
    if (resultRow.current) resultRow.current.dataset.tone = r.tone
  }, [jog])

  const publish = useCallback((moving: boolean) => {
    wheel.current?.paint(jog.pos, Math.abs(jog.vel) * tape.barPx)
    count(jog.pos)
    head.set(jog.pos, moving)
  }, [jog, tape, head, count])

  const rest = useCallback(() => {
    publish(false)
    setTurning(false)
    setPlaying(0)
    const index = Math.round(jog.pos)
    setAt(index)
    latest.current.onRest(index)
  }, [jog, publish])

  // A new run starts with the whole window behind the playhead.
  useLayoutEffect(() => {
    counted.current = -1
    setPlaying(0)
    setTurning(false)
    setAt(jog.max)
    publish(false)
    latest.current.onRest(jog.max)
  }, [jog, publish])
  // The figures at a bar can change while the playhead stays (a new replay of the same window).
  useLayoutEffect(() => { counted.current = -1; count(jog.pos) }, [read, count, jog])

  useFrame((dt) => {
    // Under the hand the wheel is moved by the hand alone.
    if (jog.mode === 'held') return
    if (jog.step(dt)) publish(true)
    else rest()
  }, turning)

  const go = () => {
    if (jog.moving) { publish(true); setTurning(true) } else rest()
  }

  // ── The hand on the wheel ─────────────────────────────────────────────────
  const held = useRef(0)
  const grab = () => {
    latest.current.onHand()
    setPlaying(0)
    jog.grab()
    held.current = jog.pos
    setTurning(false)
  }
  // The surface follows the hand, so the tape moves with it: to the right brings earlier bars under the index.
  const turn = (px: number) => {
    jog.drag(held.current - px / tape.barPx)
    publish(true)
  }
  const release = (pxPerSecond: number) => {
    if (still) jog.put(jog.notch(jog.pos).to)
    else jog.release(-pxPerSecond / tape.barPx)
    go()
  }

  // ── Transport ─────────────────────────────────────────────────────────────
  const rate = (direction: 1 | -1, slow: boolean) => ((jog.max / FULL_PLAY) * direction) / (slow ? 2 : 1)
  const play = (direction: 1 | -1) => {
    latest.current.onHand()
    if (latest.current.playing === direction) { jog.stop(); setPlaying(0); go(); return }
    // At the end there is nothing left to play, so it starts again from the other end.
    if (direction > 0 && jog.pos >= jog.max) jog.put(0)
    if (direction < 0 && jog.pos <= 0) jog.put(jog.max)
    jog.run(rate(direction, latest.current.half))
    setPlaying(direction)
    publish(true)
    setTurning(true)
  }
  const toggleHalf = () => {
    const next = !latest.current.half
    setHalf(next)
    if (latest.current.playing) jog.run(rate(latest.current.playing, next))
  }
  const travel = useCallback((to: number) => {
    setPlaying(0)
    if (still) jog.put(to)
    else jog.travel(to)
    if (jog.moving) { publish(true); setTurning(true) } else rest()
  }, [jog, still, publish, rest])
  const toTrade = (direction: 1 | -1) => {
    latest.current.onHand()
    const here = jog.mode === 'rest' ? jog.pos : Math.round(jog.pos)
    const target = direction > 0 ? tradeBars.find((b) => b > here) : [...tradeBars].reverse().find((b) => b < here)
    if (target !== undefined) travel(target)
  }
  const stepDay = (direction: 1 | -1) => {
    latest.current.onHand()
    travel(jog.dayFrom(jog.pos, direction))
  }

  useImperativeHandle(ref, () => ({
    scrub(pos, done) {
      setPlaying(0)
      jog.drag(pos)
      if (!done) { publish(true); setTurning(false); return }
      if (still) jog.put(jog.notch(jog.pos).to)
      else jog.release(0)
      go()
    },
    travel,
    playFromStart() {
      if (still) { travel(0); return }
      jog.put(0)
      jog.run(rate(1, latest.current.half))
      setPlaying(1)
      publish(true)
      setTurning(true)
    },
    stop() {
      if (!latest.current.playing) return
      jog.stop()
      setPlaying(0)
      go()
    },
  }), [jog, still, travel, publish]) // eslint-disable-line react-hooks/exhaustive-deps

  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const direction = e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'PageDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageUp' ? -1 : 0
    if (direction) {
      e.preventDefault()
      if (e.shiftKey || e.key.startsWith('Page')) { stepDay(direction); return }
      latest.current.onHand()
      setPlaying(0)
      jog.put(Math.round(jog.pos) + direction)
      rest()
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      latest.current.onHand()
      travel(e.key === 'Home' ? 0 : jog.max)
    } else if (e.key === ' ') {
      e.preventDefault()
      if (still) stepDay(1)
      else play(latest.current.playing || 1)
    }
  }

  const first = read(at)
  const ahead = tradeBars.some((b) => b > at)
  const behind = tradeBars.some((b) => b < at)
  const empty = bars.length < 2

  return (
    <section className="studio-machine" aria-label="Time machine" data-turning={turning || undefined}>
      <div className="studio-counter" ref={counter} aria-hidden="true">
        <p><Odometer ref={moment} width={widths.moment} text={first.moment} /><span className="studio-counter-unit">UTC</span></p>
        <p><span className="studio-counter-name">{symbol}</span><Odometer ref={price} width={widths.price} text={first.price} /></p>
        <p ref={resultRow} data-tone={first.tone}><span className="studio-counter-name">Replay so far</span><Odometer ref={result} width={widths.result} text={first.result} /></p>
      </div>

      <Wheel
        ref={wheel}
        tape={tape}
        times={times}
        label="Moment in the replay"
        valueNow={at}
        valueText={say(at)}
        disabled={empty}
        onGrab={grab}
        onTurn={turn}
        onRelease={release}
        onKeyDown={key}
      />

      <div className="studio-keys" role="group" aria-label="Playback">
        <button type="button" className="key" disabled={empty || stale || !behind} onClick={() => toTrade(-1)}>Previous trade</button>
        {still ? (
          <>
            <button type="button" className="key" disabled={empty || at <= 0} onClick={() => stepDay(-1)}>Step back</button>
            <button type="button" className="key" disabled={empty || at >= jog.max} onClick={() => stepDay(1)}>Step forward</button>
          </>
        ) : (
          <>
            <button type="button" className="key" aria-pressed={playing === -1} disabled={empty} onClick={() => play(-1)}>Reverse</button>
            <button type="button" className="key studio-key-play" aria-pressed={playing === 1} disabled={empty} onClick={() => play(1)}>Play</button>
            <button type="button" className="key" aria-pressed={half} disabled={empty} onClick={toggleHalf}>Half speed</button>
          </>
        )}
        <button type="button" className="key" disabled={empty || stale || !ahead} onClick={() => toTrade(1)}>Next trade</button>
        <button
          type="button"
          className="key"
          disabled={empty || stale || !('go' in deepest)}
          title={'why' in deepest ? deepest.why : undefined}
          onClick={() => { if ('go' in deepest) deepest.go() }}
        >
          Deepest loss
        </button>
      </div>

      {onDays && (
        <div className="studio-window" role="group" aria-label="How far back to replay">
          <span className="tiny quiet">Window</span>
          {RANGES.map((r) => (
            <button key={r.days} type="button" className="studio-window-key" aria-pressed={days === r.days} onClick={() => onDays(r.days)}>{r.label}</button>
          ))}
        </div>
      )}
    </section>
  )
})
