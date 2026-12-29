import { expect, type Page } from '@playwright/test'

const rand = () => Math.random().toString(36).slice(2, 8)

export interface TestUser { username: string; password: string }

/** A fresh, throwaway account per test keeps runs independent of each other and of earlier data. */
export const newUser = (prefix: 'alex' | 'sam' = 'alex'): TestUser => ({ username: `${prefix}_${rand()}`, password: `test-${rand()}-${rand()}` })

/**
 * Creates an account through the sign-up form. A new account lands on the investor profile;
 * most tests are about something else, so by default this moves on to the home page.
 * Pass `stay` to remain where sign-up leaves the reader.
 */
export async function signUp(page: Page, user: TestUser = newUser(), stay = false): Promise<TestUser> {
  await page.goto('/signup')
  await page.getByLabel('Username').fill(user.username)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Sign up' }).click()
  await expect(page).toHaveURL(/\/onboarding/)
  if (!stay) {
    await page.goto('/home')
    await expect(page).toHaveURL(/\/home/)
  }
  return user
}

export async function logIn(page: Page, user: TestUser) {
  await page.goto('/login')
  await page.getByLabel('Username').fill(user.username)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

/** Calls the API from inside the page, with the page's own cookie and CSRF token. Useful for test setup only. */
export async function apiFromPage<T>(page: Page, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
  // A proxy can answer 502 with an empty body while the API restarts or is busy. Reads are safe to
  // repeat and every write in these tests carries a request id, so a gateway error is retried; any
  // other failure is reported in the server's own words instead of as a JSON parsing error.
  return page.evaluate(async ({ method, path, body }) => {
    const call = async (url: string, init: RequestInit) => {
      let last = ''
      for (let attempt = 0; attempt < 4; attempt++) {
        const response = await fetch(url, { credentials: 'same-origin', ...init })
        const text = await response.text()
        if (response.ok) return text ? JSON.parse(text) : null
        last = `${init.method ?? 'GET'} ${url} answered ${response.status}: ${text.slice(0, 300)}`
        if (![502, 503, 504].includes(response.status)) break
        await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)))
      }
      throw new Error(last)
    }
    const home = await call('/api/me/home', {})
    return call(path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': home.csrf_token },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }, { method, path, body }) as Promise<T>
}
