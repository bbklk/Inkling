import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Activity } from './types'
import { useSession } from '@/state/session'

/** Set on each event as it arrives: true when it came as news on an open stream, false when it was part of the backlog. */
export const ARRIVED_LIVE = '_arrived_live'
/** The backlog is sent at once on connecting; anything later than this after the socket opened is news. */
const BACKLOG_MS = 1500

/** How long events are gathered before the lists they affect are read again. Short enough to feel immediate. */
const REFRESH_MS = 150

/**
 * One socket per signed-in tab. Each message is a single Activity. After a drop the
 * stream resumes from the last cursor it saw, so nothing is skipped or repeated.
 */
export function useEventStream() {
  const member = useSession((s) => s.phase === 'member')
  const client = useQueryClient()

  useEffect(() => {
    if (!member) return
    let socket: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0
    let closed = false
    const { pushEvent, setStream } = useSession.getState()
    const stale = new Set<string>()
    let refresh: ReturnType<typeof setTimeout> | null = null
    const flush = () => {
      refresh = null
      void client.invalidateQueries({ queryKey: ['home'] })
      void client.invalidateQueries({ queryKey: ['portfolio'] })
      void client.invalidateQueries({ queryKey: ['activity'] })
      for (const id of stale) void client.invalidateQueries({ queryKey: ['strategy', id] })
      stale.clear()
    }

    const open = () => {
      if (closed) return
      setStream(attempt ? 'retrying' : 'connecting')
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
      socket = new WebSocket(`${scheme}://${location.host}/events?after=${useSession.getState().cursor}`)
      let openedAt = 0
      socket.onopen = () => { attempt = 0; openedAt = performance.now(); setStream('live') }
      socket.onmessage = (message) => {
        let event: Activity
        try { event = JSON.parse(String(message.data)) as Activity } catch { return }
        if (typeof event?.cursor !== 'number') return
        // What the server sends in the first moment after connecting is the backlog since the last
        // cursor, not news. Told apart by arrival, never by comparing this clock with the server's.
        event[ARRIVED_LIVE] = openedAt > 0 && performance.now() - openedAt > BACKLOG_MS
        pushEvent(event)
        if (event.strategy_id) stale.add(event.strategy_id)
        // A burst of events (a replayed backlog, a busy strategy) refreshes the lists once, not once per event.
        refresh ??= setTimeout(flush, REFRESH_MS)
      }
      socket.onclose = () => {
        if (closed) return
        setStream('retrying')
        attempt += 1
        timer = setTimeout(open, Math.min(15000, 500 * 2 ** Math.min(attempt, 5)))
      }
      socket.onerror = () => socket?.close()
    }

    open()
    return () => {
      closed = true
      if (timer) clearTimeout(timer)
      if (refresh) clearTimeout(refresh)
      socket?.close()
      setStream('idle')
    }
  }, [member, client])
}
