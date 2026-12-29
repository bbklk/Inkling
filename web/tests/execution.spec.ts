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

/**
 * Posts to the API from inside the page and returns the status with the body, whatever the answer.
 * For calls the server is expected to refuse: the shared helper reports any refusal as an error.
 */
async function post<T>(page: Page, path: string, body: unknown): Promise<{ status: number; body: T }> {
  return page.evaluate(async ({ path, body }) => {
    const home = await (await fetch('/api/me/home', { credentials: 'same-origin' })).json()
    const response = await fetch(path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': home.csrf_token }, body: JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }, { path, body }) as Promise<{ status: number; body: T }>
}

const replay = (page: Page, s: Strategy) => apiFromPage<unknown>(page, 'POST', `/api/strategies/${s.strategy_id}/backtest`, ref(s))

/** The one control that starts a strategy, and the page's one next action. */
const startControl = (page: Page) => page.getByTestId('start')
const next = (page: Page) => page.getByTestId('next-action')
const ableToStart = (page: Page) => expect(startControl(page)).not.toHaveAttribute('aria-disabled', 'true', { timeout: 45_000 })

/** Brings a draft's review forward the way a reader does: replay it, then review it. Safe to call when it is already there. */
async function reviewForward(page: Page) {
  const heading = page.getByRole('heading', { name: 'Review your strategy' })
  await expect(async () => {
    if (await heading.isVisible()) return
    const label = ((await next(page).textContent()) ?? '').trim()
    if (label === 'Replay it' || label === 'Review and confirm') await next(page).click()
    await expect(heading).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 75_000 })
}
async function openReview(page: Page, s: Strategy) {
  await page.goto(`/strategy/${s.strategy_id}`)
  await reviewForward(page)
}

/** Brings the running view forward on a strategy page that opened with it put away beside the sentence. */
async function seeItRun(page: Page) {
  const slot = page.locator('[data-slot="running"]')
  await expect(async () => {
    if ((await slot.getAttribute('data-open')) !== null) return
    await next(page).click()
    await expect(slot).toHaveAttribute('data-open', /./, { timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
}

type Published = [value: string, state: string | null]

/** Notes, from now on, everything the page's main element publishes about the ink of a start, change by change. */
async function watchHold(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __hold: [string, string | null][] }
    w.__hold = []
    const main = document.querySelector('main')!
    const note = () => w.__hold.push([main.style.getPropertyValue('--hold'), main.getAttribute('data-holding')])
    new MutationObserver(note).observe(main, { attributes: true, attributeFilter: ['style', 'data-holding'] })
  })
}
const published = (page: Page) => page.evaluate(() => (window as unknown as { __hold: Published[] }).__hold)
const inkNow = (page: Page) => page.locator('main').evaluate((el) => `${el.style.getPropertyValue('--hold')}|${el.getAttribute('data-holding')}`)
/** Every request the page itself makes to start a strategy, with what it carried. */
function watchStarts(page: Page) {
  const sent: { request_id: string; idempotency_key: string }[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/strategies\/[^/]+\/activate$/.test(new URL(request.url()).pathname)) sent.push(request.postDataJSON())
  })
  return sent
}
const state = (page: Page) => page.locator('.exec-state h2')
const clock = (t: number) => `${new Date(t * 1000).toISOString().slice(11, 19)} UTC`

/**
 * Notes every record that is ever marked as having just arrived, on every page of the test.
 * A stamp is on screen for a moment only, so it is collected as it happens instead of being
 * looked for afterwards: the assertions then do not depend on how long it lasts.
 */
async function watchStamps(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __stamped: string[] }
    w.__stamped = []
    const look = () => {
      for (const el of document.querySelectorAll('.exec-receipt[data-arrived], .exec-feed li[data-arrived]')) {
        const id = el.getAttribute('data-cursor') ?? el.querySelector('.exec-id')?.textContent?.trim() ?? ''
        if (id && !w.__stamped.includes(id)) w.__stamped.push(id)
      }
    }
    new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-arrived'] })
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
  // The welcome page offers to log in twice, in its header and in its body; the header's is the one every page has.
  await expect(page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Log in' })).toBeVisible()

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

  await openReview(page, s)
  await expect(page.getByText(`You are agreeing to version ${s.version}`)).toBeVisible()
  // In a short window the note beside where it runs is left out, so that all ten lines stand above the control; the line itself always says where.
  if ((page.viewportSize()?.height ?? 900) > 800) await expect(page.getByText('Test money, no exchange.').first()).toBeVisible()
  // Until it is signed the sheet is a pencil document, and nothing warns about a $20 order.
  await expect(page.locator('.exec-paper .exec-outline')).not.toHaveAttribute('data-inked', /./)
  await expect(page.locator('.exec-warn')).toHaveCount(0)
  // All ten terms are on the sheet, with nothing folded away. What is committed is ink; the rule is still pencil.
  const pledge = page.locator('.exec-pledge')
  const term = (key: string) => pledge.locator(`[data-term="${key}"] dd`)
  await expect(pledge.locator('> div')).toHaveCount(10)
  await expect(page.locator('.exec-review details')).toHaveCount(0)
  await expect(term('instrument')).toHaveText('Simulated ETH, no exchange')
  await expect(term('direction')).toHaveText('Long: buy first, sell at the exit')
  await expect(term('amount')).toHaveText('$20.00 of test money')
  await expect(term('basis')).toHaveText('Right away')
  await expect(term('deadline')).toHaveText(/UTC|does not expire/)
  await expect(term('entries')).toHaveText('1')
  await expect(term('leverage')).toHaveText('1×, fixed')
  await expect(term('exit')).toContainText('Sell after')
  await expect(term('where')).toContainText('Simulation')
  await expect(term('available')).toHaveText('Yes. The simulation is always open.')
  for (const key of ['instrument', 'direction', 'amount', 'basis', 'deadline', 'entries', 'leverage', 'exit', 'where', 'available']) await expect(term(key)).toBeVisible()
  // None of the ten is behind the control that starts it: every line ends above the bar the control stands on.
  const behind = await page.evaluate(() => {
    const bar = document.querySelector('[data-slot="review"] .exec-bar')?.getBoundingClientRect().top ?? Infinity
    return [...document.querySelectorAll('[data-slot="review"] .exec-pledge > [data-term]')].filter((row) => row.getBoundingClientRect().bottom > bar + 0.5).map((row) => row.getAttribute('data-term'))
  })
  expect(behind).toEqual([])
  expect(await pledge.locator('[data-matter="ink"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-term')))).toEqual(['amount', 'leverage', 'where', 'available'])

  // The control names what starts and with what. One click sends the request; a second click right behind it sends nothing.
  const control = startControl(page)
  await expect(control).toHaveText('Start with $20.00 of test money')
  await ableToStart(page)
  const starts = watchStarts(page)
  await watchHold(page)
  await control.dblclick()
  await expect(page.locator('.exec-run')).toBeVisible()
  expect(starts).toHaveLength(1)
  expect(starts[0]!.idempotency_key).toBe(`confirm-${s.strategy_id}-v${s.version}`)
  // While the request was on its way the page published how far the ink had run: never backwards, and complete only once the server had agreed.
  const seen = await published(page)
  const flight = seen.filter(([, state]) => state === 'held').map(([value]) => Number(value))
  expect(flight.length).toBeGreaterThan(3)
  expect(flight.every((v) => v < 1)).toBe(true)
  expect(flight.every((v, i) => i === 0 || v >= flight[i - 1]!)).toBe(true)
  expect(seen.some(([value, state]) => state === 'sent' && value === '1')).toBe(true)
  expect(seen.findIndex(([, state]) => state === 'sent')).toBeGreaterThan(seen.findIndex(([, state]) => state === 'held'))
  // Once the review has left, nothing of it is left on the page.
  expect(await inkNow(page)).toBe('|null')

  // Starting leaves a record of what was agreed, with the strategy's signature and the server's own time.
  const agreed = page.locator('.exec-agreed')
  await expect(agreed).toBeVisible()
  await expect(agreed.locator('.signature[data-matter="ink"]')).toBeVisible()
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
  // The fill is marked on the live line at its own price, with a dashed ring because it is simulated.
  const live = page.locator('.exec-live')
  await expect(live.locator('.exec-stamp-shape[data-mode="Simulation"]')).toHaveCount(1)
  await expect(live.locator('.exec-live-fill')).toHaveText(`Simulated fill at ${bought.split(' at ')[1]}`)
  await expect(live.getByTestId('live-price')).toHaveText(/^\$[\d,]+\.\d\d$/, { timeout: 30_000 })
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
  // What the answer rests on is the server's own evidence: this version, its replay window and the fills on record.
  const basis = said.locator('.exec-basis')
  await expect(basis.getByText('What this answer rests on')).toBeVisible()
  await expect(basis.locator('[data-basis="version"] dd')).toHaveText(`Version ${s.version}, ETH, in the simulation`)
  await expect(basis.locator('[data-basis="replay"] dd')).toContainText(/UTC to .* UTC, .*The condition was met on \d+ days?; \d+ simulated fills?/)
  await expect(basis.locator('[data-basis="record"]')).toContainText(/Simulated fills on record\s*1/)

  // A receipt that was already there when a page opens is not stamped again.
  await page.reload()
  await seeItRun(page)
  await expect(page.locator('.exec-receipt', { hasText: oid })).toBeVisible()
  await expect(state(page)).toHaveText('Filled. Position open')
  await expect(page.locator('.exec-receipt', { hasText: oid })).not.toHaveClass(/exec-slip|m-wash/)
  await expect(page.locator('.exec-live .exec-stamp-shape')).toHaveCount(1)
  await expect(page.locator('.exec-live .exec-stamp-shape[data-landing]')).toHaveCount(0)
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
  await entry.locator('summary').first().click()
  await expect(entry).toContainText(oid)
  await expect(entry.getByRole('link', { name: 'Open the strategy' })).toHaveAttribute('href', `/strategy/${s.strategy_id}`)
  // Newest first: the fill is listed above the confirmation that led to it.
  const order = await page.locator('.exec-feed li').evaluateAll((items) => items.map((li) => li.getAttribute('data-type')))
  expect(order.indexOf('FILLED')).toBeLessThan(order.indexOf('ACTIVE'))
  expect(order[order.length - 1]).toBe('REGISTERED')

  // Closing asks first, in place, and ends with a second receipt.
  await page.goto(`/strategy/${s.strategy_id}`)
  await seeItRun(page)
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
  test.setTimeout(180_000)
  await signUp(page)
  let s = await draft(page, 'If ETH drops 3% today, buy $100 of it.', ['Simulation', 'UTC open'])
  // A drop this deep keeps the strategy waiting for the whole test, whatever the market does.
  s = await apiFromPage<Strategy>(page, 'POST', `/api/strategies/${s.strategy_id}/versions`, { ...ref(s), patch: { entry: { op: 'drop', value: 40 } } })
  await replay(page, s)

  await openReview(page, s)
  await expect(page.getByText(`You are agreeing to version ${s.version}`)).toBeVisible()
  const control = startControl(page)
  await expect(control).toHaveText('Start with $100.00 of test money')
  await expect(page.locator('.exec-pledge [data-term="basis"] dd')).toContainText('If it drops 40% from today\u2019s UTC open')
  await ableToStart(page)
  const starts = watchStarts(page)
  const draftStill = async () => {
    await expect(page.locator('.exec-run')).toHaveCount(0)
    expect((await apiFromPage<{ strategy: Strategy }>(page, 'GET', `/api/strategies/${s.strategy_id}`)).strategy.confirmation).toBeNull()
  }
  const activate = '**/api/strategies/*/activate'

  // A start the server refuses runs back and says why in the server's words. The refusal is staged here, in the
  // server's own wording for a strategy that changed elsewhere; nothing reaches the server and nothing starts.
  await page.route(activate, (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'Reload the latest version' }) }), { times: 1 })
  await control.focus()
  await page.keyboard.press('Enter')
  const refusedNote = page.locator('.exec-refused')
  await expect(refusedNote).toContainText('The server said: Reload the latest version')
  await expect(refusedNote).toContainText('Nothing was started')
  await expect.poll(() => inkNow(page)).toBe('0|null')
  await draftStill()

  // An answer that never arrives is not guessed at: the page says it is checking, reads the strategy again, and reports what it found.
  await ableToStart(page)
  await page.route(activate, (route) => route.abort('failed'), { times: 1 })
  await control.click()
  await expect(page.locator('.exec-refused[data-lost="not-started"]')).toContainText('it is still a draft, and nothing was started')
  await expect.poll(() => inkNow(page)).toBe('0|null')
  await draftStill()

  // A slow answer: the ink is on its way but never complete, the page says it is waiting, and Retry sends the same request again.
  await ableToStart(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route(activate, async (route) => { await held; await route.continue().catch(() => {}) }, { times: 1 })
  const before = starts.length
  await control.focus()
  await page.keyboard.press('Space')
  await expect(control).toHaveAttribute('aria-busy', 'true')
  await expect.poll(async () => Number((await inkNow(page)).split('|')[0])).toBeGreaterThan(0.5)
  expect(await inkNow(page)).toMatch(/^0\.\d+\|held$/)
  // A click on the control while its request is out sends nothing.
  await control.click({ force: true })
  expect(starts.length).toBe(before + 1)
  const waiting = page.locator('#exec-go-note')
  await expect(waiting).toContainText('Waiting for the server…', { timeout: 10_000 })
  expect(Number((await inkNow(page)).split('|')[0])).toBeLessThan(0.87)
  await waiting.getByRole('button', { name: 'Retry' }).click()
  await expect(page.locator('.exec-run')).toBeVisible()
  release()
  expect(starts.length).toBe(before + 2)
  expect(starts[before + 1]!.idempotency_key).toBe(starts[before]!.idempotency_key)
  expect(starts[before + 1]!.request_id).not.toBe(starts[before]!.request_id)

  await expect(state(page)).toHaveText('Watching the price')
  await expect(page.locator('.exec-away')).toHaveText(/^\d+(\.\d+)?% away$/, { timeout: 30_000 })
  // The live line carries the last checked price; a line 40% below is too far to draw to scale, so it is named at the edge.
  await expect(page.locator('.exec-live').getByTestId('live-price')).toHaveText(/^\$[\d,]+\.\d\d$/)
  await expect(page.locator('.exec-live-label')).toHaveText(/^Your line \$[\d,]+\.\d\d, below this drawing$/)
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
  await seeItRun(page)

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

  await openReview(page, s)
  const pledge = page.locator('.exec-pledge')
  await expect(pledge.locator('[data-term="where"]')).toContainText('Hyperliquid testnet')
  await expect(pledge.locator('[data-term="leverage"]')).toContainText('1×, fixed')
  await expect(pledge.locator('[data-term="amount"]')).toContainText('$100.00 of test funds')
  // The instrument is one of the ten terms on the sheet, with nothing to open.
  await expect(pledge.locator('[data-term="instrument"]')).toContainText('ETH perpetual on the Hyperliquid testnet')
  await expect(pledge.locator('[data-term="instrument"] dd')).toBeVisible()

  const r = s.execution_readiness
  const ready = !!r && r.ready && r.reason_code === 'READY' && r.leverage === 1
  test.skip(ready, 'The testnet is ready on this server, so there is no blocked state to show.')

  const panel = page.locator('.exec-ready')
  await expect(panel).toHaveAttribute('data-ready', 'false')
  await expect(panel).toContainText(/not set up|needs to be verified|leverage|margin|not responding|not been checked/)
  await expect(startControl(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(startControl(page)).toHaveText('Start with $100.00 of test funds')
  await expect(pledge.locator('[data-term="available"]')).toContainText('Not now.')
  // Clicking it anyway sends nothing.
  const starts = watchStarts(page)
  await startControl(page).click({ force: true })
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
  await expect(pledge.locator('[data-term="where"]')).toContainText('Hyperliquid testnet')
  await expect(startControl(page)).toHaveAttribute('aria-disabled', 'true')
  expect(starts).toHaveLength(0)

  // The server refuses too, with fresh readiness in the body of its refusal, and nothing is started. It is asked only
  // while the server itself still says the testnet is not ready, so nothing can reach the testnet from here.
  const fresh = (await apiFromPage<{ strategy: Strategy }>(page, 'GET', `/api/strategies/${s.strategy_id}`)).strategy.execution_readiness
  if (fresh && !fresh.ready) {
    const refused = await post<{ detail?: { execution_readiness?: Readiness } }>(page, `/api/strategies/${s.strategy_id}/activate`, {
      ...ref(s), confirmed_version: s.version, idempotency_key: `confirm-${s.strategy_id}-v${s.version}`,
    })
    expect(refused.status).toBe(409)
    expect(refused.body.detail?.execution_readiness?.ready).toBe(false)
  }
  expect((await apiFromPage<{ strategy: Strategy }>(page, 'GET', `/api/strategies/${s.strategy_id}`)).strategy.status).not.toBe('ACTIVE')

  // Only the reader's own choice moves it, and that is a new version to replay and confirm.
  await simulate.click()
  await expect(page.getByTestId('version')).toHaveText(`Version ${s.version + 1}`, { timeout: 30_000 })
  await reviewForward(page)
  await expect(page.getByText(`You are agreeing to version ${s.version + 1}`)).toBeVisible({ timeout: 30_000 })
  await expect(pledge.locator('[data-term="where"]')).toContainText('Simulation')
  await expect(pledge.locator('[data-term="amount"]')).toContainText('$100.00 of test money')
  await expect(pledge.locator('[data-term="available"]')).toContainText('Yes.')
  await expect(page.locator('.exec-ready')).toHaveCount(0)
  await ableToStart(page)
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
  test.setTimeout(150_000)
  await signUp(page)
  // A new account has $10,000 of test money. Most of it goes into a first position, so a second order of the same size no longer fits.
  // The strategy page opens the review only for a version that has been replayed, so both orders are of a size the server replays.
  const size = '6000'
  const sized = async () => {
    const made = await draft(page, 'Buy $20 of ETH now', ['Simulation'])
    const s = await apiFromPage<Strategy>(page, 'POST', `/api/strategies/${made.strategy_id}/versions`, { ...ref(made), patch: { amount: size } })
    const replayed = await post<unknown>(page, `/api/strategies/${s.strategy_id}/backtest`, ref(s))
    return { s, replayed: replayed.status === 200 }
  }
  const first = await sized()
  test.skip(!first.replayed, 'This server does not replay an order of this size, and the review opens only for a replayed version.')
  await apiFromPage<Strategy>(page, 'POST', `/api/strategies/${first.s.strategy_id}/activate`, { ...ref(first.s), confirmed_version: first.s.version, idempotency_key: `confirm-${first.s.strategy_id}-v${first.s.version}` })
  await expect.poll(async () => Number((await apiFromPage<Book>(page, 'GET', '/api/portfolio')).accounts.find((a) => a.mode === 'Simulation')!.cash), { timeout: 60_000 }).toBeLessThan(5000)
  const second = await sized()
  test.skip(!second.replayed, 'This server does not replay an order larger than the free test money, and the review opens only for a replayed version.')

  await openReview(page, second.s)
  await expect(page.getByText(`You are agreeing to version ${second.s.version}`)).toBeVisible()
  const warning = page.locator('.exec-warn[data-warn="size"]')
  await expect(warning).toContainText('more test money than the simulation has free')
  await expect(warning).toContainText(/The order is \$6,000\.00, and about \$3,9\d\d\.\d\d is free right now/)
  await expect(warning).toContainText('nothing is bought')
  // The warning does not block the start: that is the reader's decision.
  await ableToStart(page)
})

test('a right-away testnet order states both time limits before it is confirmed', async ({ page }) => {
  test.setTimeout(90_000)
  await signUp(page)
  const s = await draft(page, 'Buy $20 of ETH now', ['Testnet'])
  test.skip(s.plan.mode !== 'Testnet' || s.plan.entry.op !== 'now', 'This server did not draft a right-away testnet order from the idea.')
  await replay(page, s)

  await openReview(page, s)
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

    await openReview(page, s)
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
    // With reduced motion the same one click starts it. No ink runs while the request is out: the whole stroke appears when the server agrees.
    await ableToStart(page)
    await watchHold(page)
    await startControl(page).click()
    await expect(page.locator('.exec-run')).toBeVisible()
    expect((await published(page)).filter(([value, state]) => value !== '' || state !== null)).toEqual([['1', 'sent']])

    // The record is in ink and the state is named as soon as the running view is there.
    const agreed = page.locator('.exec-agreed')
    await expect(agreed.locator('.exec-agreed-line')).toHaveText(new RegExp(`^You agreed to version ${s.version} at \\d\\d:\\d\\d:\\d\\d UTC$`))
    await expect(state(page)).toHaveText(/Watching the price|Condition met|Filled\. Position open/)
    expect(await moving(page)).toBe(0)
    expect(await agreed.locator('.exec-outline-ink').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
    expect(await agreed.locator('.exec-outline-pencil').evaluate((el) => getComputedStyle(el).opacity)).toBe('0')
    expect(await page.locator('.exec-state h2 > span').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
    await expect(agreed.locator('.signature[data-matter="ink"]')).toBeVisible()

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
