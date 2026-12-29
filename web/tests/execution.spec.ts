import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, logIn, signUp } from './helpers'

interface Question { field: string; question: string; options: string[] }
interface Idea { idea_id: string; question: Question | null }
interface Readiness { ready: boolean; reason_code: string; leverage: number | null }
interface Strategy {
  strategy_id: string; version: number; status: string; plan: { mode: string; entry: { op: string } }
  execution_readiness: Readiness | null; confirmation: { confirmed_at: number } | null
}
interface Event { cursor: number; type: string; strategy_id?: string; version?: number }
interface Explained { reason: string }
interface Book { accounts: { mode: string; cash: string }[] }

const rid = () => Math.random().toString(36).slice(2, 14)
const ref = (s: Strategy) => ({ request_id: rid(), strategy_id: s.strategy_id, version: s.version })

/** Writes an idea and answers each question, preferring the listed answers, then returns the drafted strategy. */
async function draft(page: Page, text: string, prefer: string[]): Promise<Strategy> {
  let idea = await apiFromPage<Idea>(page, 'POST', '/api/ideas', { text, request_id: rid() })
  for (let i = 0; idea.question && i < 10; i++) {
    const q = idea.question
    const answer = q.options.find((o) => prefer.some((p) => o.toLowerCase().includes(p.toLowerCase()))) ?? q.options[0]!
    idea = await apiFromPage<Idea>(page, 'POST', `/api/ideas/${idea.idea_id}/answers`, { request_id: rid(), field: q.field, answer })
  }
  const made = await apiFromPage<{ strategies: Strategy[] }>(page, 'POST', `/api/ideas/${idea.idea_id}/strategies`, { request_id: rid() })
  return made.strategies[0]!
}

const replay = (page: Page, s: Strategy) => apiFromPage<unknown>(page, 'POST', `/api/strategies/${s.strategy_id}/backtest`, ref(s))

const confirmButton = (page: Page) => page.getByRole('button', { name: 'Confirm and start' })
const state = (page: Page) => page.locator('.exec-state h2')
const clock = (t: number) => `${new Date(t * 1000).toISOString().slice(11, 19)} UTC`

/**
 * Notes every record that is ever given the classes that stamp it, on every page of the test.
 * A stamp is on screen for a moment only, so it is collected as it happens instead of being
 * looked for afterwards: the assertions then do not depend on how long it lasts.
 */
async function watchStamps(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __stamped: string[] }
    w.__stamped = []
    const look = () => {
      for (const el of document.querySelectorAll('.exec-receipt.m-stamp, .exec-feed li.m-wash')) {
        const id = el.getAttribute('data-cursor') ?? el.querySelector('.exec-id')?.textContent?.trim() ?? ''
        if (id && !w.__stamped.includes(id)) w.__stamped.push(id)
      }
    }
    new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
  })
}
const stamped = (page: Page) => page.evaluate(() => (window as unknown as { __stamped: string[] }).__stamped)
/** Animations still running inside the execution views. With reduced motion there must be none. */
const moving = (page: Page) => page.evaluate(() => document.getAnimations().filter((a) => {
  const target = (a.effect as KeyframeEffect | null)?.target
  return !!target && !!target.closest('.exec-run, .exec-review, .exec-accounts, .exec-feed') && a.playState !== 'finished'
}).length)

test('log out lands on the welcome page, and logging back in works', async ({ page }) => {
  const user = await signUp(page)
  await page.goto('/account')
  await expect(page.getByRole('heading', { name: user.username })).toBeVisible()
  await expect(page.getByRole('link', { name: /Your investor profile/ })).toHaveAttribute('href', '/onboarding')
  await expect(page.getByRole('link', { name: /Creator earnings/ })).toHaveAttribute('href', '/earnings')

  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page.getByRole('heading', { name: 'What if you were right?' })).toBeVisible()
  expect(new URL(page.url()).pathname).toBe('/')
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible()

  // The session is really gone: a members-only page asks to log in again.
  await page.goto('/portfolio')
  await expect(page).toHaveURL(/\/login/)

  await logIn(page, user)
  await page.goto('/account')
  await expect(page.getByRole('heading', { name: user.username })).toBeVisible()
})

test('changing the password keeps this device signed in and the new password works', async ({ page }) => {
  const user = await signUp(page)
  await page.goto('/account')
  const next = `${user.password}-new`

  // A wrong current password is an answer about the form, not the end of the session.
  await page.getByLabel('Current password').fill('not-the-password')
  await page.getByLabel('New password').fill(next)
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByRole('alert')).toContainText('current password is not right')
  await expect(page).toHaveURL(/\/account/)

  await page.getByLabel('Current password').fill(user.password)
  await page.getByLabel('New password').fill(next)
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByText('Password changed.')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: user.username })).toBeVisible()

  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page.getByRole('heading', { name: 'What if you were right?' })).toBeVisible()
  await logIn(page, { username: user.username, password: next })
  await expect(page).not.toHaveURL(/\/login/)
})

test('a simulation buy fills once, and its receipt shows in the strategy, the portfolio and the activity', async ({ page }) => {
  test.setTimeout(180_000)
  await watchStamps(page)
  await signUp(page)
  const s = await draft(page, 'Buy $20 of ETH now', ['Simulation'])
  expect(s.plan.mode).toBe('Simulation')
  await replay(page, s)

  await page.goto(`/strategy/${s.strategy_id}`)
  await expect(page.getByRole('heading', { name: 'Review your strategy' })).toBeVisible()
  await expect(page.getByText(`You are agreeing to version ${s.version}`)).toBeVisible()
  await expect(page.getByText('Test money, no exchange.').first()).toBeVisible()
  // Until it is signed the sheet is a pencil document, and nothing warns about a $20 order.
  await expect(page.locator('.exec-paper .exec-outline')).not.toHaveAttribute('data-inked', /./)
  await expect(page.locator('.exec-warn')).toHaveCount(0)
  await expect(confirmButton(page)).toBeEnabled()
  await confirmButton(page).click()

  // Signing folds the review into a record of what was agreed, with the server's own time.
  const agreed = page.locator('.exec-agreed')
  await expect(agreed).toBeVisible()
  await expect(page.locator('.exec-run')).toHaveAttribute('data-moment', 'done', { timeout: 15_000 })
  await expect(page.locator('.exec-review')).toHaveCount(0)
  const now = (await apiFromPage<{ strategy: Strategy }>(page, 'GET', `/api/strategies/${s.strategy_id}`)).strategy
  expect(now.confirmation).not.toBeNull()
  await expect(agreed.locator('.exec-agreed-line')).toHaveText(`You agreed to version ${s.version} at ${clock(now.confirmation!.confirmed_at)}`)
  await expect(agreed.locator('.exec-outline')).toHaveAttribute('data-inked', 'true')
  await agreed.locator('summary').click()
  await expect(agreed).toContainText('Simulated ETH, no exchange')
  await expect(agreed).toContainText('1×, fixed')
  await expect(agreed).toContainText(/The 30-day replay of \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d UTC/)
  await agreed.locator('summary').click()

  // The worker fills it within seconds.
  const receipt = page.locator('.exec-receipt').first()
  await expect(receipt).toBeVisible({ timeout: 45_000 })
  await expect(receipt).toHaveClass(/sim/)
  await expect(receipt.getByText('Simulated fill')).toBeVisible()
  await expect(receipt).toContainText(/Bought 0\.\d+ ETH at \$[\d,]+\.\d\d/)
  await expect(receipt).toContainText(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/)
  await expect(receipt).toContainText('Fee')
  await expect(receipt).toContainText('Client order id')
  const oid = (await receipt.locator('.exec-id').first().textContent())!.trim()
  expect(oid).toMatch(/^sim-[0-9a-f]{32}$/)
  const bought = (await receipt.locator('.exec-receipt-line').textContent())!.trim()
  await expect(state(page)).toHaveText('Filled. Position open')
  // It arrived while the page was open, so it was stamped; the cash beside the state ends on the server's figure.
  expect(await stamped(page)).toEqual([oid])
  const book = await apiFromPage<Book>(page, 'GET', '/api/portfolio')
  const cash = Number(book.accounts.find((a) => a.mode === 'Simulation')!.cash)
  await expect(page.getByTestId('cash')).toHaveText(`$${cash.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} in cash`)

  // The same confirmation again changes nothing: one start, one fill.
  const key = await page.evaluate(([id, v]) => sessionStorage.getItem(`inkling.confirm.${id}.${v}`), [s.strategy_id, String(s.version)])
  expect(key).toBe(`confirm-${s.strategy_id}-v${s.version}`)
  const again = await apiFromPage<Strategy>(page, 'POST', `/api/strategies/${s.strategy_id}/activate`, { ...ref(s), confirmed_version: s.version, idempotency_key: key })
  expect(['MONITORING', 'FILLED', 'CLOSING', 'CLOSED']).toContain(again.status)
  const { events } = await apiFromPage<{ events: Event[] }>(page, 'GET', '/api/activity?after=0')
  const mine = events.filter((e) => e.strategy_id === s.strategy_id)
  expect(mine.filter((e) => e.type === 'ACTIVE')).toHaveLength(1)
  expect(mine.filter((e) => e.type === 'FILLED')).toHaveLength(1)

  // Asking why sends the question and shows the server's own answer, above the record it came from.
  const question = 'Why did you buy?'
  await page.getByRole('button', { name: question }).click()
  const said = page.locator('.exec-answer')
  const served = await apiFromPage<Explained>(page, 'POST', `/api/strategies/${s.strategy_id}/explain`, { ...ref(s), question })
  expect(served.reason).toMatch(/buy fill/)
  await expect(said.locator('.exec-said[data-from="server"]')).toHaveText(served.reason)
  await expect(said.getByText('What the record shows')).toBeVisible()
  await expect(said).toContainText(`${bought} with test money`)

  // A receipt that was already there when a page opens is not stamped again.
  await page.reload()
  await expect(page.locator('.exec-receipt', { hasText: oid })).toBeVisible()
  await expect(state(page)).toHaveText('Filled. Position open')
  await expect(page.locator('.exec-receipt', { hasText: oid })).not.toHaveClass(/m-stamp|m-wash/)
  expect(await stamped(page)).toEqual([])

  await page.goto('/portfolio')
  const inPortfolio = page.locator('.exec-receipt', { hasText: oid })
  await expect(inPortfolio).toBeVisible()
  await expect(inPortfolio.getByText('Simulated fill')).toBeVisible()
  await expect(inPortfolio).toContainText(bought)
  expect(await stamped(page)).toEqual([])
  await expect(page.getByTestId('glance')).toContainText(/You hold 0\.\d+ ETH in the simulation\. One strategy is running\./)
  const simulation = page.locator('.exec-accounts li[data-mode="Simulation"]')
  await expect(simulation.getByRole('region', { name: 'Open positions' })).toContainText(/Long 0\.\d+ ETH/)
  await expect(page.getByRole('region', { name: 'Running strategies' })).toContainText('Filled. Position open')
  await expect(simulation).toContainText('in cash')
  await expect(page.locator('.exec-accounts li[data-mode="Testnet"]')).toContainText('No testnet fills yet')

  await page.goto('/activity')
  const entry = page.locator('.exec-feed li[data-type="FILLED"]').first()
  await expect(entry).toContainText(`${bought} with test money`)
  expect(await stamped(page)).toEqual([])
  // The line's own time; the receipt folded inside the line carries a second one.
  await expect(entry.locator(':scope > time')).toHaveText(/^\d\d:\d\d:\d\d UTC$/)
  await entry.locator('summary').click()
  await expect(entry).toContainText(oid)
  await expect(entry.getByRole('link', { name: 'Open the strategy' })).toHaveAttribute('href', `/strategy/${s.strategy_id}`)
  // Newest first: the fill is listed above the confirmation that led to it.
  const order = await page.locator('.exec-feed li').evaluateAll((items) => items.map((li) => li.getAttribute('data-type')))
  expect(order.indexOf('FILLED')).toBeLessThan(order.indexOf('ACTIVE'))
  expect(order[order.length - 1]).toBe('REGISTERED')

  // Closing asks first, in place, and ends with a second receipt.
  await page.goto(`/strategy/${s.strategy_id}`)
  const close = page.getByRole('button', { name: 'Close position' })
  if (await close.waitFor({ timeout: 10_000 }).then(() => true, () => false)) {
    await close.click()
    await expect(page.getByText('Close this position now?')).toBeVisible()
    await page.getByRole('button', { name: 'Yes, close position' }).click()
  }
  await expect(state(page)).toHaveText('Closed', { timeout: 45_000 })
  await expect(page.locator('.exec-receipt')).toHaveCount(2)
  await expect(page.locator('.exec-receipt').first()).toContainText(/Sold 0\.\d+ ETH/)
  await expect(page.getByRole('button', { name: 'Close position' })).toHaveCount(0)
})

test('a waiting strategy shows its distance, and can be paused, resumed and cancelled', async ({ page }) => {
  test.setTimeout(120_000)
  await signUp(page)
  let s = await draft(page, 'If ETH drops 3% today, buy $100 of it.', ['Simulation', 'UTC open'])
  // A drop this deep keeps the strategy waiting for the whole test, whatever the market does.
  s = await apiFromPage<Strategy>(page, 'POST', `/api/strategies/${s.strategy_id}/versions`, { ...ref(s), patch: { entry: { op: 'drop', value: 40 } } })
  await replay(page, s)

  await page.goto(`/strategy/${s.strategy_id}`)
  await expect(page.getByText(`You are agreeing to version ${s.version}`)).toBeVisible()
  await confirmButton(page).click()

  await expect(state(page)).toHaveText('Watching the price')
  await expect(page.locator('.exec-away')).toHaveText(/^\d+(\.\d+)?% away$/, { timeout: 30_000 })
  await expect(page.locator('.exec-gauge')).toBeVisible()
  await expect(page.locator('.exec-clock')).toContainText(/Watching since \d\d:\d\d UTC/)
  await expect(page.locator('.exec-clock')).toContainText(/Last checked \d+ seconds? ago/)
  await expect(page.locator('.exec-clock')).toContainText(/Expires in /)
  await expect(page.getByRole('region', { name: 'Receipts', exact: true })).toContainText('No fill yet')
  await expect(page.getByRole('button', { name: 'Close position' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Resume' })).toHaveCount(0)

  // The record of what was agreed carries the plan as confirmed, not a later edit.
  await expect(page.locator('.exec-agreed-line')).toHaveText(new RegExp(`^You agreed to version ${s.version} at \\d\\d:\\d\\d:\\d\\d UTC$`))
  await page.locator('.exec-agreed summary').click()
  await expect(page.locator('.exec-agreed')).toContainText('If it drops 40% from today\u2019s UTC open')

  await page.getByRole('button', { name: /Why haven.t you bought yet\?/ }).click()
  await expect(page.locator('.exec-answer .exec-said[data-from="server"]')).toHaveText(/\$\d/)
  await expect(page.locator('.exec-answer').getByText('What the record shows')).toBeVisible()
  await expect(page.locator('.exec-answer')).toContainText('Your strategy was confirmed')

  await page.goto('/portfolio')
  const row = page.getByRole('region', { name: 'Running strategies' }).locator('li').first()
  await expect(row).toContainText('Watching the price')
  await expect(row).toContainText(/% away from your line of \$/)
  await row.getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`/strategy/${s.strategy_id}`))

  await page.getByRole('button', { name: 'Pause new trades' }).click()
  await expect(state(page)).toHaveText('Paused')
  await expect(page.getByRole('button', { name: 'Pause new trades' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Resume' }).click()
  await expect(state(page)).toHaveText('Watching the price')
  await page.getByRole('button', { name: 'Cancel open orders' }).click()
  await expect(state(page)).toHaveText('Cancelled')
  await expect(page.getByRole('region', { name: 'Receipts', exact: true })).toContainText('No fill. It was cancelled')
  await expect(page.getByRole('region', { name: 'Actions' }).getByRole('button')).toHaveCount(0)

  // The timeline tells the same story, newest first, and a resume is not mistaken for a second confirmation.
  const timeline = page.locator('.exec-timeline li')
  await expect(timeline.first()).toContainText('You cancelled it before anything was bought')
  await expect(page.locator('.exec-timeline')).toContainText('You resumed your strategy')
  await expect(page.locator('.exec-timeline')).toContainText('You paused new trades')
  await expect(page.locator('.exec-timeline').getByText('Your strategy was confirmed')).toHaveCount(1)
  // The latest entries are shown first; the rest is one press away.
  const all = page.getByRole('button', { name: /^Show all \d+ entries$/ })
  await all.click()
  await expect(timeline.last()).toContainText('Your strategy was drafted')

  await page.goto(`/activity?strategy=${s.strategy_id}`)
  await expect(page.locator('.exec-feed li').first()).toContainText('You cancelled it')
  await expect(page.getByLabel('Show')).toHaveValue(s.strategy_id)
  await expect(page.locator('.exec-feed li[data-type="REGISTERED"]')).toHaveCount(0)
  await page.getByLabel('Show').selectOption('')
  await expect(page.locator('.exec-feed li[data-type="REGISTERED"]')).toHaveCount(1)
})

test('a testnet draft that is not ready offers three choices and never switches by itself', async ({ page }) => {
  test.setTimeout(120_000)
  await signUp(page)
  const s = await draft(page, 'If ETH drops 3% today, buy $100 of it.', ['Testnet', 'UTC open'])
  expect(s.plan.mode).toBe('Testnet')
  await replay(page, s)

  await page.goto(`/strategy/${s.strategy_id}`)
  await expect(page.getByRole('heading', { name: 'Review your strategy' })).toBeVisible()
  await expect(page.getByText('ETH perpetual on the Hyperliquid testnet')).toBeVisible()
  await expect(page.getByText('1×, fixed')).toBeVisible()

  const r = s.execution_readiness
  const ready = !!r && r.ready && r.reason_code === 'READY' && r.leverage === 1
  test.skip(ready, 'The testnet is ready on this server, so there is no blocked state to show.')

  const panel = page.locator('.exec-ready')
  await expect(panel).toHaveAttribute('data-ready', 'false')
  await expect(panel).toContainText(/not set up|needs to be verified|leverage|margin|not responding|not been checked/)
  await expect(confirmButton(page)).toBeDisabled()
  await expect(page.locator('#exec-go-note')).toContainText('Orders stay off until the testnet is ready at 1× leverage')

  const check = page.getByRole('button', { name: 'Check again' })
  const simulate = page.getByRole('button', { name: 'Run it with test money instead' })
  const watch = page.getByRole('button', { name: 'Just watch it' })
  await expect(check).toBeVisible()
  await expect(simulate).toBeVisible()
  await expect(watch).toBeVisible()

  // Checking again keeps the draft on the testnet at the same version.
  await check.click()
  await expect(check).toBeEnabled()
  await expect(page.getByText(`You are agreeing to version ${s.version}`)).toBeVisible()
  await expect(page.getByText('ETH perpetual on the Hyperliquid testnet')).toBeVisible()
  await expect(confirmButton(page)).toBeDisabled()

  // The server refuses too, with fresh readiness, and nothing is started.
  const refused = await apiFromPage<{ detail?: { execution_readiness?: Readiness } }>(page, 'POST', `/api/strategies/${s.strategy_id}/activate`, {
    ...ref(s), confirmed_version: s.version, idempotency_key: `confirm-${s.strategy_id}-v${s.version}`,
  })
  expect(refused.detail?.execution_readiness?.ready).toBe(false)

  // Only the reader's own choice moves it, and that is a new version to replay and confirm.
  await simulate.click()
  await expect(page.getByText(`You are agreeing to version ${s.version + 1}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('Simulated ETH, no exchange')).toBeVisible()
  await expect(page.locator('.exec-ready')).toHaveCount(0)
  await expect(confirmButton(page)).toBeEnabled({ timeout: 45_000 })
})

test('activity loads the pages beyond the first 200 entries', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'One run of 200 writes is enough.')
  test.setTimeout(120_000)
  await signUp(page)
  // Set up from a page that is not the app: the app re-reads its data on every live event,
  // and 205 events at once would compete with the writes that cause them.
  await page.goto('/api/health')
  const idea = await page.evaluate(async () => {
    const home = await (await fetch('/api/me/home', { credentials: 'same-origin' })).json()
    const send = async (path: string, body: unknown) => {
      const response = await fetch(path, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': home.csrf_token },
        body: JSON.stringify(body),
      })
      if (!response.ok) throw new Error(`${path} failed with ${response.status}`)
      return response.json()
    }
    let idea = await send('/api/ideas', { text: 'Buy $20 of ETH now', request_id: 'paging-idea' })
    for (let i = 0; idea.question && i < 10; i++) {
      const options: string[] = idea.question.options
      idea = await send(`/api/ideas/${idea.idea_id}/answers`, { request_id: `paging-answer-${i}`, field: idea.question.field, answer: options.find((o) => o.includes('Simulation')) ?? options[0] })
    }
    // Every drafted strategy records one entry. 205 of them, plus the account opening, is one full page and six more.
    for (let done = 0; done < 205; done += 15) {
      const batch = Array.from({ length: Math.min(15, 205 - done) }, (_, i) => send(`/api/ideas/${idea.idea_id}/strategies`, { request_id: `paging-${done + i}` }))
      await Promise.all(batch)
    }
    return idea.idea_id as string
  })
  expect(idea).toBeTruthy()

  const first = await apiFromPage<{ events: Event[] }>(page, 'GET', '/api/activity?after=0')
  expect(first.events).toHaveLength(200)

  await page.goto('/activity')
  await expect(page.locator('.exec-feed li')).toHaveCount(206, { timeout: 30_000 })
  await expect(page.locator('.exec-filter')).toContainText('206 entries')
  await expect(page.locator('.exec-feed li').first()).toContainText('Your strategy was drafted')
  await expect(page.locator('.exec-feed li').last()).toContainText('Your account opened with $10,000.00 of test money')
  // Newest first across the page boundary, with no entry twice.
  const cursors = await page.locator('.exec-feed li').evaluateAll((items) => items.map((li) => Number(li.getAttribute('data-cursor'))))
  expect(new Set(cursors).size).toBe(206)
  expect(cursors).toEqual([...cursors].sort((a, b) => b - a))
})

test('the review warns when a simulation order is larger than the test money that is free', async ({ page }) => {
  test.setTimeout(90_000)
  await signUp(page)
  let s = await draft(page, 'Buy $20 of ETH now', ['Simulation'])
  // A new account has $10,000 of test money. The fee comes on top, so an order of nearly all of it cannot be filled.
  // The server refuses to replay a size like this as well, so this draft cannot be confirmed: only the warning is checked.
  s = await apiFromPage<Strategy>(page, 'POST', `/api/strategies/${s.strategy_id}/versions`, { ...ref(s), patch: { amount: '9999.99' } })
  expect(s.version).toBe(2)

  await page.goto(`/strategy/${s.strategy_id}`)
  await expect(page.getByText(`You are agreeing to version ${s.version}`)).toBeVisible()
  const warning = page.locator('.exec-warn[data-warn="size"]')
  await expect(warning).toContainText('more test money than the simulation has free')
  await expect(warning).toContainText('The order is $9,999.99, and about $10,000.00 is free right now')
  await expect(warning).toContainText('nothing is bought')
})

test('a right-away testnet order states both time limits before it is confirmed', async ({ page }) => {
  test.setTimeout(90_000)
  await signUp(page)
  const s = await draft(page, 'Buy $20 of ETH now', ['Testnet'])
  test.skip(s.plan.mode !== 'Testnet' || s.plan.entry.op !== 'now', 'This server did not draft a right-away testnet order from the idea.')
  await replay(page, s)

  await page.goto(`/strategy/${s.strategy_id}`)
  await expect(page.getByText(`You are agreeing to version ${s.version}`)).toBeVisible()
  const notice = page.locator('.exec-warn[data-warn="window"]')
  await expect(notice).toContainText('the server has 60 seconds to send the order at the current price')
  await expect(notice).toContainText('it expires and nothing is bought')
  await expect(notice).toContainText(/Confirm by \d\d:\d\d:\d\d UTC, \d+ minutes?( \d+ seconds?)? from now/)
})

test.describe('with reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } })

  test('confirming and a fill show their end states at once, with nothing left moving', async ({ page }) => {
    test.setTimeout(150_000)
    await watchStamps(page)
    await signUp(page)
    const s = await draft(page, 'Buy $20 of ETH now', ['Simulation'])
    await replay(page, s)

    await page.goto(`/strategy/${s.strategy_id}`)
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
    await expect(confirmButton(page)).toBeEnabled({ timeout: 45_000 })
    await confirmButton(page).click()

    // The record is in ink and the state is named as soon as the running view is there.
    const agreed = page.locator('.exec-agreed')
    await expect(agreed.locator('.exec-agreed-line')).toHaveText(new RegExp(`^You agreed to version ${s.version} at \\d\\d:\\d\\d:\\d\\d UTC$`))
    await expect(state(page)).toHaveText(/Watching the price|Condition met|Filled\. Position open/)
    expect(await moving(page)).toBe(0)
    expect(await agreed.locator('.exec-outline-ink').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
    expect(await agreed.locator('.exec-outline-pencil').evaluate((el) => getComputedStyle(el).opacity)).toBe('0')
    expect(await page.locator('.exec-state h2 > span').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')

    // The fill is still marked as an arrival, but it is simply there, with the final figures.
    const receipt = page.locator('.exec-receipt').first()
    await expect(receipt).toBeVisible({ timeout: 45_000 })
    await expect(state(page)).toHaveText('Filled. Position open')
    expect(await moving(page)).toBe(0)
    expect(await receipt.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
    expect(await receipt.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none')
    const book = await apiFromPage<Book>(page, 'GET', '/api/portfolio')
    const cash = Number(book.accounts.find((a) => a.mode === 'Simulation')!.cash)
    await expect(page.getByTestId('cash')).toHaveText(`$${cash.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} in cash`)
    expect(await stamped(page)).toHaveLength(1)
  })
})
