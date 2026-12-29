// Works out the dots of a large portrait away from the page, so nothing on screen waits for it.
import { dots } from '@/lib/portraits'

interface Ask { key: string; investor: string; reader: string; grid: number }

self.onmessage = (event: MessageEvent<Ask>) => {
  const { key, investor, reader, grid } = event.data
  const list = dots(investor, grid, { reader })
  const flat = new Float32Array(list.length * 3)
  list.forEach((dot, i) => {
    flat[i * 3] = dot.x
    flat[i * 3 + 1] = dot.y
    flat[i * 3 + 2] = dot.r
  })
  self.postMessage({ key, flat }, { transfer: [flat.buffer] })
}
