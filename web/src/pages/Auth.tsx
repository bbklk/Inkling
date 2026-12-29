import { useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ApiError } from '@/api/client'
import { useLogin, useRegister } from '@/api/queries'

const NAME = /^[\p{L}\p{N}_-]+$/u

function problem(mode: 'login' | 'signup', error: unknown): string {
  if (error instanceof ApiError) {
    if (mode === 'login' && (error.status === 401 || error.status === 404)) return 'That username and password do not match. Check both and try again.'
    if (mode === 'signup' && error.status === 409) return 'That username is taken. Pick another one.'
    return error.message
  }
  return 'Something went wrong. Try again.'
}

export function Auth({ mode }: { mode: 'login' | 'signup' }) {
  const search = useLocation().search
  const register = useRegister()
  const login = useLogin()
  const action = mode === 'signup' ? register : login
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [touched, setTouched] = useState(false)

  const nameError =
    username.length < 3 || username.length > 24 ? 'Use 3 to 24 characters.'
    : !NAME.test(username) ? 'Use letters, numbers, hyphens or underscores.'
    : ''
  const passError = password.length < 8 ? 'Use at least 8 characters.' : password.length > 128 ? 'Use 128 characters or fewer.' : ''

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (nameError || passError || action.isPending) return
    action.mutate({ username, password })
  }

  return (
    <>
      <header className="topbar">
        <Link className="wordmark" to="/" aria-label="Inkling, welcome page">inkling</Link>
      </header>
      <main className="page narrow">
        <form className="auth" onSubmit={submit} noValidate>
          <h1>{mode === 'signup' ? 'Make an account' : 'Welcome back'}</h1>
          <p className="quiet">
            {mode === 'signup'
              ? 'A username and a password are all it takes. You start with $10,000 of test money.'
              : 'Your ideas, running strategies and test money are where you left them.'}
          </p>
          <div className="field">
            <label htmlFor="username">Username</label>
            <input
              id="username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
              value={username} maxLength={24} onChange={(e) => setUsername(e.target.value.trim())}
              aria-invalid={touched && !!nameError} aria-describedby="username-help"
            />
            <span id="username-help" className={touched && nameError ? 'help error' : 'help'}>
              {touched && nameError ? nameError : mode === 'signup' ? '3 to 24 letters, numbers, hyphens or underscores.' : '\u00a0'}
            </span>
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password" name="password" type={show ? 'text' : 'password'}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              value={password} maxLength={128} onChange={(e) => setPassword(e.target.value)}
              aria-invalid={touched && !!passError} aria-describedby="password-help"
            />
            <span id="password-help" className={touched && passError ? 'help error' : 'help'}>
              {touched && passError ? passError : mode === 'signup' ? 'At least 8 characters.' : '\u00a0'}
            </span>
            <label className="small" style={{ fontWeight: 400, display: 'flex', gap: 8, alignItems: 'center', minHeight: 32 }}>
              <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} style={{ width: 18, height: 18, minHeight: 0 }} />
              Show password
            </label>
          </div>
          {action.isError && <p className="notice error" role="alert">{problem(mode, action.error)}</p>}
          <button className="btn ink wide" type="submit" disabled={action.isPending}>
            {action.isPending ? (mode === 'signup' ? 'Making your account' : 'Logging in') : mode === 'signup' ? 'Sign up' : 'Log in'}
          </button>
          <p className="small quiet">
            {mode === 'signup' ? 'Already have an account? ' : 'New here? '}
            <Link to={(mode === 'signup' ? '/login' : '/signup') + search}>{mode === 'signup' ? 'Log in' : 'Sign up'}</Link>
          </p>
        </form>
      </main>
    </>
  )
}
