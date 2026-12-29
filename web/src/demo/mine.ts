import { useMemo } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useSession } from '@/state/session'

/**
 * What the reader has added to the Community Square in this browser: replies, likes and views
 * of their own. It is display state for the demo and nothing else. It is kept apart per
 * account, holds only what is shown on the page, and is never sent to the server or read by
 * anything that deals with orders, accounts, positions, fills or explanations.
 */

export interface MyReply { id: string; talk: string; text: string; at: number }
export interface MyTalk { id: string; title: string; body: string; feePct: string; at: number }

export interface Mine {
  replies: MyReply[]
  /** Ids of the views and replies the reader liked. */
  likes: string[]
  /** The reader's own sample posts, newest first. */
  talks: MyTalk[]
  /** Ids of the reader's own sample posts that carry the one example follower. */
  followed: string[]
}

const NOTHING: Mine = { replies: [], likes: [], talks: [], followed: [] }
/** What is kept for an account, whole: a saved value from before a field existed is filled in. */
const whole = (kept: Partial<Mine> | undefined): Mine => (kept ? { ...NOTHING, ...kept } : NOTHING)

/** The capital an example follower is worked with, in example dollars. */
export const EXAMPLE_CAPITAL = 1000
/** The example fee rates a sample post can carry, in percent a year. */
export const FEE_CHOICES = ['0', '0.5', '1', '2'] as const

/**
 * The fee on a sample post, as an example: the capital times the yearly rate, and that over
 * 365 days. These are example numbers worked in the browser. Nothing real is ever computed here.
 */
export function exampleFee(feePct: string, followers: number, capital = EXAMPLE_CAPITAL) {
  const perYear = (capital * followers * Number(feePct)) / 100
  return { capital: capital * followers, perYear, perDay: perYear / 365 }
}

interface SquareState {
  byUser: Record<string, Mine>
  reply: (user: string, talk: string, text: string) => void
  unreply: (user: string, id: string) => void
  like: (user: string, id: string) => void
  publish: (user: string, post: { title: string; body: string; feePct: string }) => string
  unpublish: (user: string, id: string) => void
  /** Puts the one example follower on a sample post of the reader's own, or takes them off. */
  simulate: (user: string, talk: string, on: boolean) => void
}

/** Plain text only, with runs of space folded and a length that fits the page. */
export const plain = (text: string, limit: number) => text.replace(/\s+/g, ' ').trim().slice(0, limit).trim()

export const REPLY_MAX = 280
export const TITLE_MAX = 80
export const BODY_MAX = 400

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

export const useSquare = create<SquareState>()(
  persist(
    (set) => {
      const change = (user: string, next: (mine: Mine) => Mine) =>
        set((s) => ({ byUser: { ...s.byUser, [user]: next(whole(s.byUser[user])) } }))
      return {
        byUser: {},
        reply: (user, talk, text) => {
          const said = plain(text, REPLY_MAX)
          if (said) change(user, (m) => ({ ...m, replies: [...m.replies, { id: `mine-${stamp()}`, talk, text: said, at: Date.now() }] }))
        },
        unreply: (user, id) => change(user, (m) => ({ ...m, replies: m.replies.filter((r) => r.id !== id) })),
        like: (user, id) => change(user, (m) => ({ ...m, likes: m.likes.includes(id) ? m.likes.filter((l) => l !== id) : [...m.likes, id] })),
        publish: (user, post) => {
          const id = `mine-${stamp()}`
          change(user, (m) => ({ ...m, talks: [{ id, title: plain(post.title, TITLE_MAX), body: plain(post.body, BODY_MAX), feePct: post.feePct, at: Date.now() }, ...m.talks] }))
          return id
        },
        unpublish: (user, id) => change(user, (m) => ({
          ...m, talks: m.talks.filter((t) => t.id !== id), replies: m.replies.filter((r) => r.talk !== id), followed: m.followed.filter((f) => f !== id),
        })),
        simulate: (user, talk, on) => change(user, (m) => {
          if (!m.talks.some((t) => t.id === talk)) return m
          const others = m.followed.filter((f) => f !== talk)
          return { ...m, followed: on ? [...others, talk] : others }
        }),
      }
    },
    { name: 'inkling.square.v1', version: 1, partialize: (s) => ({ byUser: s.byUser }) },
  ),
)

/** The signed-in reader's own additions, and the actions that change them. Another account sees none of it. */
export function useMine() {
  const user = useSession((s) => s.user?.username ?? '')
  const kept = useSquare((s) => s.byUser[user])
  const mine = useMemo(() => whole(kept), [kept])
  const { reply, unreply, like, publish, unpublish, simulate } = useSquare.getState()
  return {
    user,
    mine,
    reply: (talk: string, text: string) => reply(user, talk, text),
    unreply: (id: string) => unreply(user, id),
    like: (id: string) => like(user, id),
    publish: (post: { title: string; body: string; feePct: string }) => publish(user, post),
    unpublish: (id: string) => unpublish(user, id),
    simulate: (talk: string, on: boolean) => simulate(user, talk, on),
  }
}
