import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Activity } from './types'
import { useSession } from '@/state/session'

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

    const open = () => {
      if (closed) return
      setStream(attempt ? 'retrying' : 'connecting')
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
      socket = new WebSocket(`${scheme}://${location.host}/events?after=${useSession.getState().cursor}`)
      socket.onopen = () => { attempt = 0; setStream('live') }
      socket.onmessage = (message) => {
        let event: Activity
        try { event = JSON.parse(String(message.data)) as Activity } catch { return }
        if (typeof event?.cursor !== 'number') return
        pushEvent(event)
        void client.invalidateQueries({ queryKey: ['home'] })
        void client.invalidateQueries({ queryKey: ['portfolio'] })
        void client.invalidateQueries({ queryKey: ['activity'] })
        if (event.strategy_id) void client.invalidateQueries({ queryKey: ['strategy', event.strategy_id] })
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
      socket?.close()
      setStream('idle')
    }
  }, [member, client])
}
