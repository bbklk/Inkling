import { useEffect, useId, useRef, useState } from 'react'
import { useFlags } from '@/lib/flags'

/**
 * Turns the two previews on and off, so a page can be compared with and without them in place.
 * It is offered only where a preview was asked for (by address or by build); elsewhere nothing
 * of it is rendered and both previews are off.
 */
export function PreviewSwitch() {
  const { offered, journeyPaths, figures, set } = useFlags()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  if (!offered) return null
  const count = Number(journeyPaths) + Number(figures)
  return (
    <div className="preview-switch" ref={box}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        Preview <span className="num">{count === 0 ? 'off' : count === 2 ? 'on' : '1 of 2'}</span>
      </button>
      {open && (
        <div className="preview-switch-panel" id={id} role="group" aria-label="Preview features">
          <label>
            <input type="checkbox" checked={journeyPaths} onChange={(e) => set({ journeyPaths: e.target.checked })} />
            <span>
              <b>Journey paths</b>
              <small>Your questions and answers along a line you can walk back along.</small>
            </span>
          </label>
          <label>
            <input type="checkbox" checked={figures} onChange={(e) => set({ figures: e.target.checked })} />
            <span>
              <b>Figures</b>
              <small>A small person walks the line while you wait or choose.</small>
            </span>
          </label>
          <p className="tiny quiet">Off, every page works exactly as before. The choice stays in this browser.</p>
        </div>
      )}
    </div>
  )
}
