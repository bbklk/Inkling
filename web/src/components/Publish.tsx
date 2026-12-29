import { useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '@/api/client'
import { feeText, isReplayed, suggestTitle, useDiscover, usePublish, type Post } from '@/api/community'
import type { Backtest, Strategy } from '@/api/types'
import { ChoiceToken, NumberToken } from '@/components/Token'
import { utcStamp } from '@/lib/format'
import { exitText, planText } from '@/lib/plan'
import { useSession } from '@/state/session'
import '@/styles/community.css'

const TITLE_MAX = 70
const THESIS_MAX = 240

/** Key order differs between responses, so plans are compared by content. */
function sameJson(a: unknown, b: unknown): boolean {
  const canon = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canon)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
    : v
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b))
}

function problem(error: unknown, version: number): string {
  if (!(error instanceof ApiError)) return 'Something went wrong and nothing was published. Try again.'
  if (error.status === 409 && error.detail === 'Run a 30-day replay first') return `Replay the last 30 days of version ${version} first, then publish.`
  if (error.status === 409) return 'This strategy changed somewhere else, so nothing was published. Reload the page to see the latest version.'
  return error.message
}

/** A link that can be copied with one tap. Falls back to selecting the text where the clipboard is unavailable. */
export function ShareLink({ path, open = true }: { path: string; open?: boolean }) {
  const id = useId()
  const field = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState<'no' | 'yes' | 'select'>('no')
  const url = `${location.origin}${path}`

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied('yes')
    } catch {
      field.current?.focus()
      field.current?.select()
      setCopied(document.execCommand?.('copy') ? 'yes' : 'select')
    }
  }

  return (
    <div style={{ maxWidth: 760 }}>
      <div className="com-share">
        <label className="sr" htmlFor={id}>Share link</label>
        <input id={id} ref={field} readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn" onClick={copy}>Copy link</button>
        {open && <Link className="btn line" to={path}>Open the post</Link>}
      </div>
      <p className="tiny quiet" role="status" style={{ marginTop: 6, minHeight: '1.5em' }}>
        {copied === 'yes' ? 'Link copied.' : copied === 'select' ? 'The link is selected. Copy it from here.' : ''}
      </p>
    </div>
  )
}

function Published({ post }: { post: Post }) {
  return (
    <div className="com-form" aria-live="polite">
      <p className="result">
        <b>Published.</b> {'\u201C'}{post.title}{'\u201D'} is on Discover as a snapshot of version {post.version}, posted {utcStamp(post.created_at)}.
      </p>
      <ShareLink path={`/post/${post.id}`} />
      <p className="small quiet" style={{ maxWidth: 640 }}>
        Later edits to this strategy do not change the post. Followers use test money only, and the {feeText(post.fee_pct)} a year fee
        is counted on that test money. It is illustrative and never charged.
      </p>
    </div>
  )
}

/**
 * Posts one replayed version of a strategy to Discover.
 * The server publishes only the current version, and only once it has a 30-day replay.
 */
export function Publish({ strategy, versions, backtest }: { strategy: Strategy; versions: Strategy[]; backtest: Backtest | null }) {
  const me = useSession((s) => s.user)
  const discover = useDiscover()
  const publish = usePublish()
  const ids = useId()

  // A copied strategy starts from someone else's sentence, which is theirs to keep.
  const copied = (strategy.assumptions[0] ?? '').startsWith('Based on ')
  const suggested = suggestTitle(strategy.plan)
  const [title, setTitle] = useState<string | null>(null)
  const [thesis, setThesis] = useState(() => (copied ? '' : strategy.original_idea.trim().slice(0, THESIS_MAX)))
  const [fee, setFee] = useState(1)
  const [touched, setTouched] = useState(false)

  const shownTitle = title ?? suggested
  const replayed = isReplayed(strategy, backtest)
  const titleError = shownTitle.trim() ? '' : 'Give the post a title.'
  const thesisError = thesis.trim() ? '' : 'Write one sentence on why you believe this.'

  // The post made from exactly this version, found again after a reload.
  const existing =
    (publish.data && publish.data.version === strategy.version ? publish.data : undefined)
    ?? discover.data?.posts.find((p) => !p.demo && p.creator === me?.username && p.version === strategy.version && sameJson(p.plan, strategy.plan))

  const options = [...versions]
    .sort((a, b) => b.version - a.version)
    .map((v) => ({
      value: String(v.version),
      label: v.version === strategy.version ? `version ${v.version}` : `version ${v.version} (restore it first)`,
      disabled: v.version !== strategy.version,
    }))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!replayed || titleError || thesisError || publish.isPending) return
    publish.mutate({ strategy_id: strategy.strategy_id, version: strategy.version, title: shownTitle.trim(), thesis: thesis.trim(), fee_pct: String(fee) })
  }

  return (
    <section className="panel" aria-labelledby={`${ids}-heading`}>
      <h2 id={`${ids}-heading`}>Publish</h2>
      {existing ? <Published post={existing} /> : (
        <form className="com-form" onSubmit={submit} noValidate>
          <p className="com-say">
            Post{' '}
            <ChoiceToken value={String(strategy.version)} options={options} label="Version to publish" onChange={() => undefined} />
            {' '}of this rule for others to follow, with a simulated fee of{' '}
            <NumberToken
              value={fee} min={0} max={5} step={0.25} perPx={0.02}
              format={(v) => `${v}%`} label="Simulated management fee, percent a year"
              onLive={setFee} onCommit={setFee} disabled={publish.isPending}
            />
            {' '}a year.
          </p>
          <p className="small" style={{ maxWidth: 640 }}>
            <span className="quiet">The rule being posted: </span>{planText(strategy.plan)} {exitText(strategy.plan)}.
          </p>

          <div className="field" style={{ maxWidth: 640 }}>
            <label htmlFor={`${ids}-title`}>Title</label>
            <input
              id={`${ids}-title`} value={shownTitle} maxLength={TITLE_MAX} autoComplete="off"
              onChange={(e) => setTitle(e.target.value)}
              aria-invalid={touched && !!titleError} aria-describedby={`${ids}-title-help`}
            />
            <span id={`${ids}-title-help`} className={touched && titleError ? 'help error' : 'help'}>
              {touched && titleError ? titleError : `Suggested from the rule. Change it to anything up to ${TITLE_MAX} characters.`}
            </span>
          </div>

          <div className="field" style={{ maxWidth: 640 }}>
            <label htmlFor={`${ids}-thesis`}>Your view, in one sentence</label>
            <textarea
              id={`${ids}-thesis`} rows={2} value={thesis} maxLength={THESIS_MAX}
              placeholder="Why do you think this will work?"
              onChange={(e) => setThesis(e.target.value)}
              aria-invalid={touched && !!thesisError} aria-describedby={`${ids}-thesis-help`}
            />
            <span id={`${ids}-thesis-help`} className={touched && thesisError ? 'help error' : 'help num'}>
              {touched && thesisError ? thesisError : `${thesis.length} of ${THESIS_MAX} characters. Shown on the post in your words.`}
            </span>
          </div>

          <p className="small" style={{ maxWidth: 640 }}>
            The post is a snapshot of version {strategy.version}: later edits do not change it. Followers use test money only,
            and the fee is counted on that test money. It is illustrative and never charged.
          </p>

          {!replayed && (
            <p className="notice pencil" style={{ maxWidth: 640 }}>
              Replay the last 30 days of version {strategy.version} first. A post always carries its replay, so readers see how the rule did.
            </p>
          )}
          {publish.isError && <p className="notice error" role="alert" style={{ maxWidth: 640 }}>{problem(publish.error, strategy.version)}</p>}

          <div className="actions">
            <button className="btn ink" type="submit" disabled={!replayed || publish.isPending}>Publish</button>
            {publish.isPending && <span className="busy" role="status">Publishing</span>}
          </div>
        </form>
      )}
    </section>
  )
}
