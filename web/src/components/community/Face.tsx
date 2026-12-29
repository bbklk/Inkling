import type { Profile } from '@/api/community'

/**
 * One small line drawing per motif the server names for an example creator, in a 40 by 40 box.
 * A motif this file does not know is simply not drawn: the initials and colours still are.
 */
const MOTIFS: Record<string, string> = {
  pulse: 'M2 22h9l3-9 5 16 4-11 2 4h13',
  spark: 'M20 5v30M5 20h30M10 10l20 20M30 10 10 30',
  tag: 'M7 20 20 7h13v13L20 33zM27.5 12.5h.1',
  oak: 'M20 36V21M20 21c-9 0-11-7-8-11 3-4 8-2 8 3 0-5 5-7 8-3 3 4 1 11-8 11z',
  sun: 'M20 13a7 7 0 1 0 .1 0M20 3v5M20 32v5M3 20h5M32 20h5M8 8l3.5 3.5M28.5 28.5 32 32M32 8l-3.5 3.5M11.5 28.5 8 32',
  moon: 'M27 6a15 15 0 1 0 7 22A12 12 0 0 1 27 6z',
  helix: 'M3 11c9 0 8 18 17 18s8-18 17-18M3 29c9 0 8-18 17-18s8 18 17 18',
  cloud: 'M11 29a7 7 0 0 1 1-14 9 9 0 0 1 17-1 7 7 0 0 1 1 15z',
  wave: 'M1 16c5-7 9-7 13 0s8 7 12 0 8-7 13 0M1 27c5-7 9-7 13 0s8 7 12 0 8-7 13 0',
  prism: 'M20 6 34 32H6zM0 23l12-2M27 19l13 3M27 24l13 7',
  calendar: 'M7 9h26v24H7zM7 16h26M14 5v7M26 5v7',
  spring: 'M8 35l24-6-24-6 24-6-24-6 24-6',
  leaf: 'M8 32C8 16 17 7 33 7c0 16-9 25-25 25zM8 32 25 15',
  chip: 'M12 12h16v16H12zM17 5v7M23 5v7M17 28v7M23 28v7M5 17h7M5 23h7M28 17h7M28 23h7',
  flame: 'M20 4c2 8 10 10 10 19a10 10 0 0 1-20 0c0-5 2-7 5-9 0 5 2 6 3 6 0-6-1-10 2-16z',
  compass: 'M20 5a15 15 0 1 0 .1 0M26 14l-4 9-8 3 4-9z',
  heart: 'M20 34S5 24 5 14a7.5 7.5 0 0 1 15-2 7.5 7.5 0 0 1 15 2c0 10-15 20-15 20z',
  pendulum: 'M7 5h26M20 5l9 19M30.5 28.5a4.5 4.5 0 1 0 .1 0',
  steps: 'M3 34h8v-8h8v-8h8v-8h10',
  kite: 'M20 3l11 13-11 15L9 16zM20 3v28M9 16h22M20 31c0 3 4 3 4 6',
}

/** Up to two letters to stand for a name that came with no profile. */
const lettersOf = (name: string) => (name.match(/[A-Za-z0-9]/)?.[0] ?? '?').toUpperCase()

/**
 * A creator's face. An example creator's is drawn here from the server's recipe (initials, two
 * colours and a motif); a registered person has no profile, so theirs is a plain initial. The
 * name is always written beside it, so the drawing itself is hidden from screen readers.
 */
export function Face({ profile, name, size = 36 }: { profile?: Profile | null; name: string; size?: number }) {
  const avatar = profile?.avatar
  const motif = avatar ? MOTIFS[avatar.motif] : undefined
  const ink = avatar?.color ?? 'var(--graphite)'
  const letters = avatar?.initials ?? lettersOf(name)
  return (
    <svg className="com-face" width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" focusable="false" data-motif={avatar?.motif}>
      <circle cx="20" cy="20" r="20" fill={avatar?.background ?? 'var(--wash)'} />
      {motif && <path d={motif} fill="none" stroke={ink} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" opacity="0.3" />}
      <text x="20" y="20" dy="0.36em" textAnchor="middle" fill={ink} fontSize={letters.length > 1 ? 15 : 17} fontWeight="700" letterSpacing="-0.02em">{letters}</text>
    </svg>
  )
}
