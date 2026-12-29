import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { usePreview } from '@/api/queries'
import { Curve } from '@/components/Curve'
import { Legend, Mark } from '@/components/Mark'
import { ChoiceToken, NumberToken } from '@/components/Token'
import { plural, pct, usd, utcClock, utcDay, utcStamp } from '@/lib/format'
import { runningDrop, type Point } from '@/lib/rule'
import { useSession } from '@/state/session'

const SPANS = [
  { value: '24h', label: '24 hours', days: undefined },
  { value: '7d', label: '7 days', days: 7 },
  { value: '30d', label: '30 days', days: 30 },
] as const
type Span = (typeof SPANS)[number]['value']

const ASSETS = [
  { value: 'ETH', label: 'ETH' },
  { value: 'BTC', label: 'BTC' },
] as const
type Asset = (typeof ASSETS)[number]['value']

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** The rule lives in the address bar, so a setting can be shared or reloaded as is. */
function readUrl() {
  const q = new URLSearchParams(location.search)
  const drop = Number(q.get('drop'))
  const amount = Number(q.get('amount'))
  const span = q.get('span')
  const symbol = q.get('symbol')
  return {
    drop: Number.isFinite(drop) && drop > 0 ? clamp(Math.round(drop * 10) / 10, 0.3, 10) : 3,
    amount: Number.isFinite(amount) && amount > 0 ? clamp(Math.round(amount / 5) * 5, 15, 100) : 100,
    span: (SPANS.some((w) => w.value === span) ? span : '30d') as Span,
    symbol: (ASSETS.some((a) => a.value === symbol) ? symbol : 'ETH') as Asset,
  }
}

const examples = [
  { text: 'If ETH drops 3% today, buy $100 of it.', kind: 'A clear instruction', ask: 'Measure the drop from which price?', options: ['UTC open', 'Instruction price'] },
  { text: 'Biotech is going to be massive.', kind: 'A view on a sector', ask: 'How do you want in?', options: ['Broad ETF', 'Focused growth', 'Momentum', 'Gradual entry'] },
  { text: 'I\u2019m nervous about the market this month.', kind: 'A feeling', ask: 'Which holdings should we look at?', options: ['My portfolio', 'Hypothetical portfolio'] },
]

export function Welcome() {
  const member = useSession((s) => s.phase === 'member')
  const [rule, setRule] = useState(readUrl)
  const [example, setExample] = useState(0)
  const range = SPANS.find((w) => w.value === rule.span)!
  const preview = usePreview(rule.symbol, range.days)

  useEffect(() => {
    const q = new URLSearchParams({ drop: rule.drop.toFixed(1), amount: String(rule.amount), span: rule.span, symbol: rule.symbol })
    history.replaceState(history.state, '', `${location.pathname}?${q}${location.hash}`)
  }, [rule])

  const points = useMemo<Point[]>(() => (preview.data?.bars ?? []).map((b) => ({ time: b.time, price: b.close })), [preview.data])

  const run = useMemo(() => runningDrop(points, rule.drop, rule.amount), [points, rule.drop, rule.amount])
  // While another asset or range loads, the picture still shows the previous one: name what is drawn.
  const symbol = preview.data?.symbol ?? rule.symbol
  const live = !preview.data?.days || preview.data.days <= 1
  const shown = preview.data ? (live ? '24 hours' : `${preview.data.days} days`) : range.label
  const last = points[points.length - 1]
  const span = shown
  const n = run.hits.length
  const when = (time: number) => (live ? utcClock(time).replace(' UTC', '') : utcDay(time))
  const closing = live ? 'now' : 'at the end'

  return (
    <div className="welcome">
      <header className="topbar">
        <Link className="wordmark" to="/" aria-label="Inkling">inkling</Link>
        <nav aria-label="Account">
          <a href="#how">How it works</a>
          {member ? <Link className="btn small" to="/home">Open Inkling</Link> : (
            <>
              <Link to="/login">Log in</Link>
              <Link className="btn small" to="/signup">Sign up</Link>
            </>
          )}
        </nav>
      </header>

      <div className="copy">
        <h1>What if you were right?</h1>
        <p className="say">
          Buy{' '}
          <NumberToken
            value={rule.amount} min={15} max={100} step={5} perPx={0.4}
            format={(v) => `$${v}`} label="Amount to buy each time, in dollars"
            onLive={(amount) => setRule((r) => ({ ...r, amount }))}
            onCommit={(amount) => setRule((r) => ({ ...r, amount }))}
          />{' '}
          of <ChoiceToken value={rule.symbol} options={ASSETS} label="Which asset" onChange={(symbol) => setRule((r) => ({ ...r, symbol }))} />{' '}
          when it drops{' '}
          <NumberToken
            value={rule.drop} min={0.3} max={10} step={0.1} perPx={0.02}
            format={(v) => `${v.toFixed(1)}%`} label="Drop from the recent high, in percent"
            onLive={(drop) => setRule((r) => ({ ...r, drop }))}
            onCommit={(drop) => setRule((r) => ({ ...r, drop }))}
          />{' '}
          from its high, over the last{' '}
          <ChoiceToken value={rule.span} options={SPANS} label="How far back to look" onChange={(span) => setRule((r) => ({ ...r, span }))} />.
        </p>
        <p className="hint">Drag a highlighted number sideways, or tap it to type. Tap a highlighted word to change it.</p>
      </div>

      <div className="plot">
        {preview.isPending && <p className="busy" role="status" style={{ padding: '40px var(--gutter)' }}>Loading real {rule.symbol} prices</p>}
        {preview.isError && (
          <div style={{ padding: '24px var(--gutter)' }}>
            <p className="notice error" role="alert">{rule.symbol} prices for the last {range.label} could not be loaded, so there is nothing to replay yet.</p>
            <button className="btn line small" style={{ marginTop: 12 }} onClick={() => preview.refetch()}>Try again</button>
          </div>
        )}
        {points.length > 1 && (
          <Curve
            points={points}
            stepLine={run.line}
            dots={run.hits.map((h) => ({ time: h.time, price: h.price, kind: 'replay' as const, title: `Would have bought at ${usd(h.price)}, ${utcStamp(h.time)}` }))}
            endLabel={last ? `${usd(last.price)} ${closing}` : undefined}
            axis={live ? 'clock' : 'day'}
            bleed
            drawIn
            label={`${symbol} price over the last ${span}, with ${plural(n, 'replayed buy')}`}
          />
        )}
      </div>

      <div className="answer">
        <div>
          {points.length > 1 && (
            <p className="lede num" aria-live="polite">
              {n > 0 ? (
                <>
                  It would have bought <b>{plural(n, 'time')}</b>, at {usd(run.average)} on average
                  {n <= 4 && <> ({run.hits.map((h) => when(h.time)).join(', ')}{live ? ' UTC' : ''})</>}.
                  That {usd(run.spent, 0)} would be worth <b>{usd(run.value)}</b> {closing}, <b className={run.returnPct <= -0.005 ? 'neg' : undefined}>{pct(run.returnPct)}</b>.
                  Its worst moment was <span className={run.worstPct <= -0.005 ? 'neg' : undefined}>{pct(run.worstPct)}</span>.
                  Buying it all at the start instead: {pct(run.holdPct)}.
                </>
              ) : (
                <>
                  {symbol} never fell {rule.drop.toFixed(1)}% from a high in the last {span}, so nothing would have been bought.
                  Try a smaller drop.
                </>
              )}
            </p>
          )}
          {preview.data && (
            <p className="tiny quiet" style={{ marginTop: 8 }}>
              <Mark kind="replay">Replay, not a trade.</Mark>{' '}
              Real {symbol} prices from {preview.data.source}, {preview.data.interval} bars,{' '}
              {live ? <>as of {utcStamp(preview.data.as_of)}</> : <>{preview.data.days} complete UTC days ending {utcStamp(preview.data.end)}</>}
              {preview.data.stale ? '. These prices are out of date and shown as a dated example' : ''}. Test money only.
            </p>
          )}
        </div>
        <Legend
          kinds={['suggestion', 'replay', 'simulated', 'testnet']}
          captions={{
            suggestion: 'Pencil: a rule nobody has confirmed',
            replay: 'Replay: where it would have bought',
            simulated: 'Simulated fill: test money, no exchange',
            testnet: 'Ink: a real fill on the testnet',
          }}
        />
      </div>

      <section className="how" id="how" aria-label="How it works">
        <div>
          <h2>Say it.</h2>
          <p>Write what you think will happen, the way you would say it to a friend.</p>
          <div className="demo">
            <div className="chips" role="group" aria-label="Example things to say">
              {examples.map((e, i) => (
                <button key={e.text} className="chip" aria-pressed={i === example} onClick={() => setExample(i)}>{e.text}</button>
              ))}
            </div>
            <p className="small" style={{ marginTop: 12, color: 'var(--ink)' }}>
              {examples[example]!.kind}. Inkling asks: <b style={{ fontWeight: 600 }}>{examples[example]!.ask}</b>{' '}
              <span className="quiet">{examples[example]!.options.join(' / ')}</span>
            </p>
          </div>
        </div>
        <div>
          <h2>Shape it.</h2>
          <p>Your idea comes back as one sentence. Every highlighted word is a control.</p>
          <div className="demo">
            <p className="serif" style={{ fontSize: 'var(--t-26)', lineHeight: 1.3, color: 'var(--ink)' }}>
              When {symbol} drops{' '}
              <NumberToken
                value={rule.drop} min={0.3} max={10} step={0.1} perPx={0.02}
                format={(v) => `${v.toFixed(1)}%`} label="Drop in percent, second control"
                onLive={(drop) => setRule((r) => ({ ...r, drop }))}
                onCommit={(drop) => setRule((r) => ({ ...r, drop }))}
              />
              , buy.
            </p>
            <p className="small num" style={{ marginTop: 10, color: 'var(--ink)' }}>
              That happened {plural(n, 'time')} in the last {span}.
            </p>
          </div>
        </div>
        <div>
          <h2>Watch it.</h2>
          <p>Once you confirm, the server keeps watching. Every step is recorded and can be explained.</p>
          <div className="demo">
            <ul className="small num" style={{ display: 'grid', gap: 8, color: 'var(--ink)' }} aria-label="Example record">
              <li><Mark kind="waiting">14:23 UTC</Mark> Watching, 0.6% from your line</li>
              <li><Mark kind="simulated">14:41 UTC</Mark> Bought with test money</li>
              <li><Mark kind="testnet">14:41 UTC</Mark> Filled on the testnet</li>
            </ul>
            <p className="tiny quiet" style={{ marginTop: 10 }}>An example of the record, not real activity.</p>
          </div>
        </div>
      </section>
    </div>
  )
}
