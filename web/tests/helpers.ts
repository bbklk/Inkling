import { expect, type Page } from '@playwright/test'

const rand = () => Math.random().toString(36).slice(2, 8)

export interface TestUser { username: string; password: string }

/** A fresh, throwaway account per test keeps runs independent of each other and of earlier data. */
export const newUser = (prefix: 'alex' | 'sam' = 'alex'): TestUser => ({ username: `${prefix}_${rand()}`, password: `test-${rand()}-${rand()}` })

export async function signUp(page: Page, user: TestUser = newUser()): Promise<TestUser> {
  await page.goto('/signup')
  await page.getByLabel('Username').fill(user.username)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Sign up' }).click()
  await expect(page).not.toHaveURL(/\/signup/)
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
  return page.evaluate(async ({ method, path, body }) => {
    const home = await (await fetch('/api/me/home', { credentials: 'same-origin' })).json()
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': home.csrf_token },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return response.json()
  }, { method, path, body }) as Promise<T>
}
