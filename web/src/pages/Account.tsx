import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation } from '@tanstack/react-query'
import { ApiError, post } from '@/api/client'
import { useLogout, usePersona } from '@/api/queries'
import type { Session } from '@/api/types'
import { useSession } from '@/state/session'
import '@/styles/execution.css'

/**
 * A wrong current password comes back as 401. That is an answer about the form, not the end
 * of the session, so it must not trigger the global sign-out that other 401s do.
 */
function useChangePasswordHere() {
  return useMutation({
    mutationFn: (body: { current_password: string; new_password: string }) =>
      post<Session>('/api/auth/change-password', body, { quiet401: true }),
  })
}

function problem(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'The current password is not right, so nothing was changed. Check it and try again.'
    if (error.status === 422) return 'The new password needs 8 to 128 characters. Nothing was changed.'
    return `${error.message} Your password was not changed.`
  }
  return 'Something went wrong and your password was not changed. Try again.'
}

export function Account() {
  const user = useSession((s) => s.user)
  const navigate = useNavigate()
  const logout = useLogout()
  const change = useChangePasswordHere()
  const persona = usePersona()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [show, setShow] = useState(false)
  const [touched, setTouched] = useState(false)

  const currentError = current.length === 0 ? 'Enter your current password.' : ''
  const nextError =
    next.length < 8 ? 'Use at least 8 characters.'
    : next.length > 128 ? 'Use 128 characters or fewer.'
    : next === current ? 'Pick a password that is different from the current one.'
    : ''

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (currentError || nextError || change.isPending) return
    change.mutate(
      { current_password: current, new_password: next },
      { onSuccess: () => { setCurrent(''); setNext(''); setTouched(false) } },
    )
  }

  // Ending the session while this members-only page is still on screen sends the reader to the login
  // form, and leaving for the welcome page is not instant: the router changes pages in its own time and
  // the welcome page may still be loading. So the session is ended at the moment this page has really
  // been left, and the reader lands on the welcome page every time.
  const leaving = useRef(false)
  const [asked, setAsked] = useState(false)
  const end = useRef(logout.mutate)
  end.current = logout.mutate
  const giveUp = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (giveUp.current) clearTimeout(giveUp.current)
    if (leaving.current) end.current()
  }, [])

  const logOut = () => {
    if (leaving.current) return
    leaving.current = true
    setAsked(true)
    navigate('/', { replace: true })
    // If the welcome page never arrives, the reader still asked to log out.
    giveUp.current = setTimeout(() => {
      if (!leaving.current) return
      leaving.current = false
      end.current()
    }, 6000)
  }

  return (
    <main className="page narrow">
      <div className="exec-account">
        <header>
          <h1 className="exec-title">{user?.username ?? 'Your account'}</h1>
          <p className="exec-sub">Signed in as {user?.username ?? 'you'}. Everything in this account is test money.</p>
        </header>

        <ul className="exec-links" aria-label="More about your account">
          <li>
            <Link to="/onboarding">
              <b>Your investor profile</b>
              {persona.data ? (
                <>
                  <span className="exec-persona" data-testid="persona">
                    {persona.data.investor ? `You read ideas the way ${persona.data.investor === 'Custom' ? 'you described yourself' : `${persona.data.investor} would`}.` : 'No investor chosen yet.'}{' '}
                    {persona.data.risk_label === 'Unspecified' ? 'You have not said what you do when prices fall.' : `When prices fall, you said you would: ${persona.data.risk_label.toLowerCase()}.`}{' '}
                    {persona.data.first_idea && <>An idea to try: <q>{persona.data.first_idea}</q></>}
                  </span>
                  <span className="tiny">{persona.data.explanation} It is read whenever one of your ideas is turned into a rule. Open it to change it.</span>
                </>
              ) : (
                <span>How you like to invest. It is read whenever one of your ideas is turned into a rule.</span>
              )}
            </Link>
          </li>
          <li>
            <Link to="/earnings">
              <b>Creator earnings</b>
              <span>Illustrative fees from people who follow a strategy you shared.</span>
            </Link>
          </li>
        </ul>

        <form className="exec-form" onSubmit={submit} noValidate aria-label="Change password">
          <h2>Change password</h2>
          <p className="small quiet">Changing it signs you out on every other device. You stay signed in here.</p>
          <div className="field">
            <label htmlFor="current-password">Current password</label>
            <input
              id="current-password" name="current-password" type={show ? 'text' : 'password'} autoComplete="current-password"
              value={current} maxLength={128} onChange={(e) => setCurrent(e.target.value)}
              aria-invalid={touched && !!currentError} aria-describedby="current-password-help"
            />
            <span id="current-password-help" className={touched && currentError ? 'help error' : 'help'}>{touched && currentError ? currentError : '\u00a0'}</span>
          </div>
          <div className="field">
            <label htmlFor="new-password">New password</label>
            <input
              id="new-password" name="new-password" type={show ? 'text' : 'password'} autoComplete="new-password"
              value={next} maxLength={128} onChange={(e) => setNext(e.target.value)}
              aria-invalid={touched && !!nextError} aria-describedby="new-password-help"
            />
            <span id="new-password-help" className={touched && nextError ? 'help error' : 'help'}>{touched && nextError ? nextError : '8 to 128 characters.'}</span>
            <label className="small" style={{ fontWeight: 400, display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}>
              <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} style={{ width: 18, height: 18, minHeight: 0 }} />
              Show passwords
            </label>
          </div>
          <div aria-live="polite">
            {change.isError && !change.isPending && <p className="notice error" role="alert">{problem(change.error)}</p>}
            {change.isSuccess && !change.isPending && <p className="notice" role="status">Password changed. Your other devices have been signed out, and you are still signed in here.</p>}
          </div>
          <button className="btn" type="submit" disabled={change.isPending} style={{ justifySelf: 'start' }}>
            {change.isPending ? 'Changing password' : 'Change password'}
          </button>
        </form>

        <section className="exec-out" aria-label="Log out">
          <h2>Log out</h2>
          <p className="small quiet">Your strategies keep running on the server while you are logged out.</p>
          <button type="button" className="btn line" onClick={logOut} disabled={asked || logout.isPending}>{asked ? 'Logging out' : 'Log out'}</button>
        </section>
      </div>
    </main>
  )
}
