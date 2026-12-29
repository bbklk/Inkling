import { create } from 'zustand'
import type { Activity, User } from '@/api/types'

type Phase = 'checking' | 'guest' | 'member'

interface SessionState {
  phase: Phase
  user: User | null
  /** Live events since this tab opened, newest last. The cursor resumes the stream after a drop. */
  events: Activity[]
  cursor: number
  stream: 'idle' | 'connecting' | 'live' | 'retrying'
  signIn: (user: User) => void
  signOut: () => void
  pushEvent: (event: Activity) => void
  seedCursor: (cursor: number) => void
  setStream: (stream: SessionState['stream']) => void
}

export const useSession = create<SessionState>((set) => ({
  phase: 'checking',
  user: null,
  events: [],
  cursor: 0,
  stream: 'idle',
  signIn: (user) => set({ phase: 'member', user }),
  signOut: () => set({ phase: 'guest', user: null, events: [], cursor: 0, stream: 'idle' }),
  pushEvent: (event) =>
    set((s) => (event.cursor <= s.cursor ? s : { events: [...s.events.slice(-199), event], cursor: event.cursor })),
  seedCursor: (cursor) => set((s) => (cursor > s.cursor ? { cursor } : s)),
  setStream: (stream) => set({ stream }),
}))
