import { create } from 'zustand'

/**
 * Two additions that can be switched on and off on their own, for comparing a page with and
 * without them:
 *
 *   journeyPaths  an idea's questions and answers laid along a line the reader can walk back along
 *   figures       a small drawn person who walks those lines while the reader waits or chooses
 *
 * With both off every page behaves exactly as it did before they existed. Nothing here is saved
 * on the server: the choice belongs to this browser.
 *
 * Where the starting value comes from, strongest first: the address (`?preview=on`, `?preview=off`,
 * or `?journey=on&figures=off` for one at a time), then what this browser chose before, then the
 * build (`VITE_INKLING_PREVIEW=on` makes a preview build that starts with both on).
 */
export interface PreviewFlags {
  journeyPaths: boolean
  figures: boolean
}

interface FlagState extends PreviewFlags {
  /** The switch is offered once a preview has been asked for by address or by build. */
  offered: boolean
  set: (next: Partial<PreviewFlags>) => void
}

const KEY = 'inkling.preview'
const onOff = (value: string | null): boolean | null => (value === 'on' || value === '1' ? true : value === 'off' || value === '0' ? false : null)

/** Works out the starting flags. Exported for tests: `search` is `location.search`, `stored` the saved JSON. */
export function startingFlags(search: string, stored: string | null, build: string | undefined): PreviewFlags & { offered: boolean } {
  const built = onOff(build ?? null) ?? false
  let flags: PreviewFlags = { journeyPaths: built, figures: built }
  let offered = built
  if (stored) {
    try {
      const saved = JSON.parse(stored) as Partial<PreviewFlags>
      flags = { journeyPaths: saved.journeyPaths === true, figures: saved.figures === true }
      offered = true
    } catch { /* a damaged value is ignored */ }
  }
  const params = new URLSearchParams(search)
  const both = onOff(params.get('preview'))
  if (both !== null) { flags = { journeyPaths: both, figures: both }; offered = true }
  const journey = onOff(params.get('journey'))
  if (journey !== null) { flags = { ...flags, journeyPaths: journey }; offered = true }
  const figures = onOff(params.get('figures'))
  if (figures !== null) { flags = { ...flags, figures }; offered = true }
  return { ...flags, offered }
}

const read = (): string | null => {
  try { return localStorage.getItem(KEY) } catch { return null }
}
const write = (flags: PreviewFlags) => {
  try { localStorage.setItem(KEY, JSON.stringify(flags)) } catch { /* private mode: the choice lasts for this page only */ }
}

const start = startingFlags(
  typeof location === 'undefined' ? '' : location.search,
  typeof localStorage === 'undefined' ? null : read(),
  import.meta.env.VITE_INKLING_PREVIEW as string | undefined,
)
if (start.offered) write({ journeyPaths: start.journeyPaths, figures: start.figures })

export const useFlags = create<FlagState>((set, get) => ({
  ...start,
  set: (next) => {
    set({ ...next, offered: true })
    const { journeyPaths, figures } = get()
    write({ journeyPaths, figures })
  },
}))

/** For code outside React. */
export const flags = (): PreviewFlags => {
  const { journeyPaths, figures } = useFlags.getState()
  return { journeyPaths, figures }
}
