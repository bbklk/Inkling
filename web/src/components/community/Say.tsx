import { useEffect, useRef, useState, type FormEvent } from 'react'
import { BODY_MAX, FEE_CHOICES, TITLE_MAX, plain, useMine } from '@/demo/mine'

/**
 * A sample post of the reader's own: a view in one line, why they hold it, and an example fee
 * rate. It is kept in this browser under their account and is never sent to the server.
 */
export function Say({ onPosted }: { onPosted: (id: string) => void }) {
  const { publish } = useMine()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [fee, setFee] = useState<string>('1')
  const first = useRef<HTMLInputElement>(null)
  const ready = plain(title, TITLE_MAX) !== ''

  useEffect(() => { if (open) first.current?.focus() }, [open])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready) return
    const id = publish({ title, body, feePct: fee })
    setTitle('')
    setBody('')
    setOpen(false)
    onPosted(id)
  }

  if (!open) {
    return <p className="sq-say-open"><button type="button" className="btn line" onClick={() => setOpen(true)}>Post a view of your own</button></p>
  }
  return (
    <form className="sq-say sq-post" aria-label="A sample post of your own" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
      <label htmlFor="say-title">Your view, in one line</label>
      <input
        id="say-title" ref={first} type="text" maxLength={TITLE_MAX} autoComplete="off" placeholder="I buy ETH after a 5% dip."
        value={title} onChange={(e) => setTitle(e.target.value)}
      />
      <label htmlFor="say-body">Why you think so</label>
      <textarea id="say-body" rows={3} maxLength={BODY_MAX} value={body} onChange={(e) => setBody(e.target.value)} />
      <label htmlFor="say-fee">Example fee, percent a year</label>
      <select id="say-fee" className="num" value={fee} onChange={(e) => setFee(e.target.value)}>
        {FEE_CHOICES.map((choice) => <option key={choice} value={choice}>{choice}%</option>)}
      </select>
      <div className="actions">
        <button type="submit" className="btn ink" disabled={!ready}>Post to this demo</button>
        <button type="button" className="btn plain" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <p className="tiny quiet">Plain text. A sample post is kept in this browser under your account and is not sent to the server: visible in this demo, to you.</p>
    </form>
  )
}
