import { useState, type CSSProperties } from 'react'
import { Face } from '@/components/community/Face'
import { FigureMark } from '@/components/Figure'
import { STAGE, ago, authorOf, profileOf, repliesTo, talkOf, type Talk } from '@/demo/community'
import type { Mine, MyTalk } from '@/demo/mine'
import { plural } from '@/lib/format'

export const DEMO_LABEL = 'Demo community \u00b7 Sample profiles and activity'

/** How many replies a view has: the scripted ones and the reader's own. */
export const replyCount = (talk: string, mine: Mine) => repliesTo(talk).length + mine.replies.filter((r) => r.talk === talk).length
/** A scripted like count, plus one when the reader liked it. */
export const likeCount = (id: string, base: number, mine: Mine) => base + (mine.likes.includes(id) ? 1 : 0)

// The ground the people stand on: a thin pencil line with a slow rise and fall. It is scenery
// and carries no value. Heights are in pixels above its middle; places are 0..1 across the stage.
const groundAt = (t: number) => 11 * Math.sin((t * 1.15 + 0.08) * Math.PI * 2) + 5 * Math.sin((t * 2.7 + 0.4) * Math.PI * 2)
const GROUND_MID = 38
const GROUND = (() => {
  const points: string[] = []
  for (let i = -3; i <= 53; i++) {
    const t = i / 50
    points.push(`${i === -3 ? 'M' : 'L'}${(t * 1000).toFixed(1)} ${(GROUND_MID - groundAt(t)).toFixed(2)}`)
  }
  return points.join(' ')
})()

/**
 * The square: a few people standing at fixed places, each saying one thing. A person and
 * their bubble are one button that opens what they said, with the replies under it.
 */
export function Square({ mine, open, nods, onOpen }: {
  mine: Mine
  /** The view that is open over the square, if any: its author reads along. */
  open: string | null
  /** How often the reader has agreed with each view during this visit: its author raises a hand once each time. */
  nods: Readonly<Record<string, number>>
  onOpen: (talk: string) => void
}) {
  // The one person under the pointer or the keyboard's focus looks out at the reader. The rest stand still.
  const [near, setNear] = useState<string | null>(null)
  return (
    <section className="sq" aria-labelledby="sq-heading">
      <h2 id="sq-heading" className="sr">Community Square</h2>
      <p className="sq-label">{DEMO_LABEL}</p>
      <div className="sq-stage">
        <svg className="sq-ground" viewBox="0 0 1000 60" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <path className="line" data-matter="pencil" d={GROUND} fill="none" />
        </svg>
        <ul>
          {STAGE.map((place) => {
            const talk = talkOf(place.talk)
            const author = talk && authorOf(talk.author)
            if (!talk || !author) return null
            const replies = replyCount(talk.id, mine)
            return (
              <li key={talk.id} style={{ '--at': place.at, '--rise': `${groundAt(place.at).toFixed(1)}px` } as CSSProperties}>
                <button
                  type="button" className="sq-person" aria-label={`${author.id}: ${talk.title}`} onClick={() => onOpen(talk.id)}
                  onPointerEnter={() => setNear(talk.id)} onPointerLeave={() => setNear((id) => (id === talk.id ? null : id))}
                  onFocus={() => setNear(talk.id)} onBlur={() => setNear((id) => (id === talk.id ? null : id))}
                >
                  <span className="sq-bubble">{talk.title}</span>
                  {/* The small drawn person stands here when figures are switched on. It is decoration. */}
                  <span className="sq-slot" data-figure-slot={author.figure} aria-hidden="true">
                    <FigureMark
                      look={author.figure} height={72} facing={place.facing} gaze={0}
                      stance={open === talk.id ? 'read' : near === talk.id ? 'look' : 'stand'} agreed={nods[talk.id] ?? 0}
                    />
                  </span>
                  {/* With figures switched off, the person's face marks their place on the line. */}
                  <span className="sq-marker" aria-hidden="true"><Face profile={profileOf(author)} name={author.id} size={38} /></span>
                  <span className="sq-name">
                    <b>{author.id}</b>
                    <span>{author.personality} {'\u00b7'} {plural(replies, 'reply', 'replies')}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}

/** One view in the feed: who said it, what they said, and how much was said back. */
function TalkRow({ talk, mine, onOpen }: { talk: Talk; mine: Mine; onOpen: (talk: string) => void }) {
  const author = authorOf(talk.author)
  if (!author) return null
  return (
    <li>
      <button type="button" className="sq-row" onClick={() => onOpen(talk.id)}>
        <Face profile={profileOf(author)} name={author.id} size={32} />
        <span>
          <span className="sq-row-title">{talk.title}</span>
          <span className="sq-row-meta num">
            <b>{author.id}</b> {'\u00b7'} {plural(replyCount(talk.id, mine), 'reply', 'replies')} {'\u00b7'} {plural(likeCount(talk.id, talk.likes, mine), 'like')} {'\u00b7'} {ago(talk.minutesAgo)}
          </span>
        </span>
      </button>
    </li>
  )
}

function MyTalkRow({ talk, mine, name, onOpen }: { talk: MyTalk; mine: Mine; name: string; onOpen: (talk: string) => void }) {
  return (
    <li>
      <button type="button" className="sq-row" onClick={() => onOpen(talk.id)}>
        <Face name={name} size={32} />
        <span>
          <span className="sq-row-title">{talk.title}</span>
          <span className="sq-row-meta num">
            <b>You</b> {'\u00b7'} {plural(mine.replies.filter((r) => r.talk === talk.id).length, 'reply', 'replies')}
            {mine.followed.includes(talk.id) && <> {'\u00b7'} 1 example follower</>} {'\u00b7'} {ago((Date.now() - talk.at) / 60_000)} {'\u00b7'} <i>Visible in this demo</i>
          </span>
        </span>
      </button>
    </li>
  )
}

/** The views as a list: the reader's own first, then the scripted ones, newest first. */
export function TalkRows({ talks, mine, name, onOpen }: { talks: readonly Talk[]; mine: Mine; name: string; onOpen: (talk: string) => void }) {
  const ordered = [...talks].sort((a, b) => a.minutesAgo - b.minutesAgo)
  return (
    <ul className="sq-rows">
      {mine.talks.map((talk) => <MyTalkRow key={talk.id} talk={talk} mine={mine} name={name} onOpen={onOpen} />)}
      {ordered.map((talk) => <TalkRow key={talk.id} talk={talk} mine={mine} onOpen={onOpen} />)}
    </ul>
  )
}
