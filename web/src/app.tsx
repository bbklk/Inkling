import { lazy, Suspense, useEffect, useRef } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { onUnauthorized } from '@/api/client'
import { useHome } from '@/api/queries'
import { useEventStream } from '@/api/events'
import { useSession } from '@/state/session'
import { Shell } from '@/components/Shell'
import { Welcome } from '@/pages/Welcome'
import { GraphiteDefs } from '@/components/Line'

// Each screen is its own chunk: the welcome page stays small and a slow connection
// only pays for the screen it opens.
const Auth = lazy(() => import('@/pages/Auth').then((m) => ({ default: m.Auth })))
const Onboarding = lazy(() => import('@/pages/Onboarding').then((m) => ({ default: m.Onboarding })))
const Home = lazy(() => import('@/pages/Home').then((m) => ({ default: m.Home })))
const IdeaPage = lazy(() => import('@/pages/Idea').then((m) => ({ default: m.IdeaPage })))
const StrategyPage = lazy(() => import('@/pages/Strategy').then((m) => ({ default: m.StrategyPage })))
const LabPage = lazy(() => import('@/pages/Lab').then((m) => ({ default: m.LabPage })))
const PortfolioPage = lazy(() => import('@/pages/Portfolio').then((m) => ({ default: m.PortfolioPage })))
const ActivityPage = lazy(() => import('@/pages/Activity').then((m) => ({ default: m.ActivityPage })))
const Discover = lazy(() => import('@/pages/Discover').then((m) => ({ default: m.Discover })))
const PostPage = lazy(() => import('@/pages/Post').then((m) => ({ default: m.PostPage })))
const Earnings = lazy(() => import('@/pages/Earnings').then((m) => ({ default: m.Earnings })))
const Account = lazy(() => import('@/pages/Account').then((m) => ({ default: m.Account })))

const Opening = ({ text = 'Opening' }: { text?: string }) => (
  <main className="page"><p className="busy" role="status">{text}</p></main>
)

/** A new page starts at its top; going back or forward keeps the browser's own position. */
function ScrollToTop() {
  const { pathname } = useLocation()
  const kind = useNavigationType()
  useEffect(() => {
    if (kind === 'PUSH') window.scrollTo(0, 0)
  }, [pathname, kind])
  return null
}

function Members() {
  const phase = useSession((s) => s.phase)
  const location = useLocation()
  if (phase === 'checking') return <Opening text="Opening your account" />
  if (phase === 'guest') return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />
  return <Shell><Suspense fallback={<Opening />}><Outlet /></Suspense></Shell>
}

function Guests() {
  const phase = useSession((s) => s.phase)
  const location = useLocation()
  const next = new URLSearchParams(location.search).get('next')
  // Someone who just created an account here starts with their investor profile;
  // someone who was already signed in, or who logged in, goes where they were heading.
  const arrivedAsGuest = useRef(false)
  if (phase === 'guest') arrivedAsGuest.current = true
  if (phase === 'member') {
    const fresh = arrivedAsGuest.current && location.pathname === '/signup'
    return <Navigate to={next && next.startsWith('/') && !next.startsWith('//') ? next : fresh ? '/onboarding' : '/home'} replace />
  }
  return <Suspense fallback={<Opening />}><Outlet /></Suspense>
}

export function App() {
  const client = useQueryClient()
  useHome()
  useEventStream()
  useEffect(() => {
    // Any authenticated call that comes back 401 ends the local session at once.
    onUnauthorized(() => {
      useSession.getState().signOut()
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'preview' && q.queryKey[0] !== 'health' })
    })
  }, [client])

  return (
    <>
    <GraphiteDefs />
    <ScrollToTop />
    <Routes>
      <Route path="/" element={<Welcome />} />
      <Route element={<Guests />}>
        <Route path="/login" element={<Auth mode="login" />} />
        <Route path="/signup" element={<Auth mode="signup" />} />
      </Route>
      <Route element={<Members />}>
        <Route path="/onboarding" element={<Onboarding />} />
        <Route path="/home" element={<Home />} />
        <Route path="/idea/:id" element={<IdeaPage />} />
        <Route path="/strategy/:id" element={<StrategyPage />} />
        <Route path="/strategy/:id/lab" element={<LabPage />} />
        <Route path="/portfolio" element={<PortfolioPage />} />
        <Route path="/activity" element={<ActivityPage />} />
        <Route path="/discover" element={<Discover />} />
        <Route path="/post/:id" element={<PostPage />} />
        <Route path="/earnings" element={<Earnings />} />
        <Route path="/account" element={<Account />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  )
}
