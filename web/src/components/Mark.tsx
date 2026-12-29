/**
 * One small glyph per kind of record, always next to its name in words.
 * Shape carries the meaning; colour only repeats it.
 */
export type MarkKind = 'suggestion' | 'replay' | 'simulated' | 'testnet' | 'watch' | 'waiting' | 'stopped' | 'problem'

const names: Record<MarkKind, string> = {
  suggestion: 'Suggestion',
  replay: 'Replay',
  simulated: 'Simulated fill',
  testnet: 'Testnet fill',
  watch: 'Watching only',
  waiting: 'Waiting',
  stopped: 'Stopped',
  problem: 'Needs attention',
}

export function Glyph({ kind, size = 16 }: { kind: MarkKind; size?: number }) {
  const c = size / 2
  const common = { width: size, height: size, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': true as const }
  switch (kind) {
    case 'suggestion':
      return <svg {...common}><circle cx={c} cy={c} r={c - 2} fill="none" stroke="#8a8f98" strokeWidth="1.6" strokeDasharray="2 2.6" /></svg>
    case 'replay':
      return <svg {...common}><circle cx={c} cy={c} r={c - 2.4} fill="#fff" stroke="#3157f6" strokeWidth="2" /></svg>
    case 'simulated':
      return <svg {...common}><circle cx={c} cy={c} r={c - 2.4} fill="#e8ecff" stroke="#3157f6" strokeWidth="2" strokeDasharray="3 2" /></svg>
    case 'testnet':
      return <svg {...common}><circle cx={c} cy={c} r={c - 1.5} fill="#3157f6" /></svg>
    case 'watch':
      return <svg {...common}><circle cx={c} cy={c} r={c - 2} fill="none" stroke="#5b616b" strokeWidth="1.6" strokeDasharray="1 3" strokeLinecap="round" /><circle cx={c} cy={c} r="1.8" fill="#5b616b" /></svg>
    case 'waiting':
      return <svg {...common}><circle cx={c} cy={c} r={c - 2} fill="none" stroke="#3157f6" strokeWidth="1.8" /><path d={`M${c} ${c - 3.4}V${c}h2.8`} fill="none" stroke="#3157f6" strokeWidth="1.6" strokeLinecap="round" /></svg>
    case 'stopped':
      return <svg {...common}><rect x="3" y="3" width={size - 6} height={size - 6} rx="1.5" fill="none" stroke="#171717" strokeWidth="1.8" /></svg>
    case 'problem':
      return <svg {...common}><path d={`M${c} 2 ${size - 2} ${size - 2.5}H2Z`} fill="none" stroke="#c0391f" strokeWidth="1.8" strokeLinejoin="round" /></svg>
  }
}

export function Mark({ kind, children }: { kind: MarkKind; children?: React.ReactNode }) {
  return (
    <span className="mark" data-kind={kind}>
      <Glyph kind={kind} />
      {children ?? names[kind]}
    </span>
  )
}

export function Legend({ kinds, captions }: { kinds: MarkKind[]; captions?: Partial<Record<MarkKind, string>> }) {
  return (
    <ul className="legend" aria-label="How to read the marks">
      {kinds.map((k) => (
        <li key={k} className="mark" style={{ fontWeight: 400, color: 'var(--graphite)' }}>
          <Glyph kind={k} />
          {captions?.[k] ?? names[k]}
        </li>
      ))}
    </ul>
  )
}
