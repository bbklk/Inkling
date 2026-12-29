import type { ReactNode } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { Companion } from '@/components/Companion'
import { LiveNotice } from '@/components/LiveNotice'
import { PreviewSwitch } from '@/components/PreviewSwitch'
import { useSession } from '@/state/session'

const links = [
  { to: '/home', label: 'Create' },
  { to: '/discover', label: 'Discover' },
  { to: '/portfolio', label: 'Portfolio' },
  { to: '/activity', label: 'Activity' },
]

export function Shell({ children }: { children: ReactNode }) {
  const user = useSession((s) => s.user)
  const stream = useSession((s) => s.stream)
  return (
    <>
      <header className="topbar">
        <Link className="wordmark" to="/home" aria-label="Inkling, home">inkling</Link>
        <nav className="primary" aria-label="Main">
          {links.map((l) => <NavLink key={l.to} to={l.to}>{l.label}</NavLink>)}
          <NavLink to="/account">{user?.username ?? 'Account'}</NavLink>
        </nav>
        <span className="topbar-end">
          <PreviewSwitch />
          <span className="stream" data-state={stream} role="status">
            <i aria-hidden="true" />
            {stream === 'live' ? 'Live' : stream === 'retrying' ? 'Reconnecting' : 'Connecting'}
          </span>
        </span>
      </header>
      <LiveNotice />
      {children}
      <nav className="tabs" aria-label="Main">
        {links.map((l) => <NavLink key={l.to} to={l.to}>{l.label}</NavLink>)}
        <NavLink to="/account">You</NavLink>
      </nav>
      <Companion />
    </>
  )
}
