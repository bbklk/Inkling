import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'

interface Question { field: string; question: string; options: string[] }
interface Idea { idea_id: string; question: Question | null }
interface Strategy { strategy_id: string; version: number; status: string; plan: { mode: string } }
interface Position { open: boolean; strategy_id: string; mode: string; quantity: string; symbol: string; price: string; opened_at: number; mark?: string; unrealized?: string; market_time?: number }
interface Fill { oid: string; strategy_id: string; mode: string; side: string; quantity: string; symbol: string; price: string }
interface Order { strategy_id: string; mode: string; status: string; cloid: string; [field: string]: unknown }
interface Book { accounts: { mode: string; cash: string; realized: string; fees: string }[]; positions: Position[]; fills: Fill[]; orders: Order[] }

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
const replay = (page: Page, s: Strategy) => apiFromPage<unknown>(page, 'POST', `/api/strategies/${s.strategy_id}/backtest`, { ...ref(s), days: 30 })
const start = (page: Page, s: Strategy) =>
  apiFromPage<Strategy>(page, 'POST', `/api/strategies/${s.strategy_id}/activate`, { ...ref(s), confirmed_version: s.version, idempotency_key: `confirm-${s.strategy_id}-v${s.version}` })
const readBook = (page: Page) => apiFromPage<Book>(page, 'GET', '/api/portfolio')

/** A simulated buy that has filled: the idea, its answers, its replay and its start, all through the API. */
async function simulatedBuy(page: Page): Promise<{ strategy: Strategy; book: Book }> {
  const strategy = await draft(page, 'Buy $20 of ETH now', ['Simulation'])
  expect(strategy.plan.mode).toBe('Simulation')
  await replay(page, strategy)
  await start(page, strategy)
  let book = await readBook(page)
  await expect.poll(async () => { book = await readBook(page); return book.fills.length }, { timeout: 60_000 }).toBe(1)
  return { strategy, book }
}

// The page's own formatting, written out again here so a figure on screen is compared with the server's, digit for digit.
const fixed = (n: number, digits: number) => (n < 0 ? '\u2212' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const usd = (value: string | number) => fixed(Number(value), 2)
const money = (value: string | number) => { const n = Number(value); return fixed(n, n !== 0 && Math.abs(n) < 1 ? 4 : 2) }
const utcMinute = (t: number) => `${new Date(t * 1000).toISOString().slice(0, 10)} ${new Date(t * 1000).toISOString().slice(11, 16)} UTC`

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const figure = (scope: Locator, label: string) => scope.locator('.pf-figures > div', { hasText: label }).locator('dd')
const simulation = (page: Page) => page.locator('.exec-accounts li[data-mode="Simulation"]')
const testnet = (page: Page) => page.locator('.exec-accounts li[data-mode="Testnet"]')

/** Notes every receipt that is ever marked as having just arrived: the mark is on screen for a moment only. */
async function watchStamps(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __stamped: string[] }
    w.__stamped = []
    const look = () => {
      for (const el of document.querySelectorAll('.exec-receipt[data-arrived]')) {
        const id = el.querySelector('.exec-id')?.textContent?.trim() ?? ''
        if (id && !w.__stamped.includes(id)) w.__stamped.push(id)
      }
    }
    new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-arrived'] })
  })
}
const stamped = (page: Page) => page.evaluate(() => (window as unknown as { __stamped: string[] }).__stamped)
/** Animations still running anywhere on the portfolio page. */
const moving = (page: Page) => page.evaluate(() => document.getAnimations().filter((a) => {
  const target = (a.effect as KeyframeEffect | null)?.target
  return !!target && !!target.closest('main.pf') && a.playState !== 'finished'
}).length)

test('a new reader sees the test money that is waiting, one sentence, and a way to the writing line', async ({ page }) => {
  await signUp(page)
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/portfolio')
  await expect(page.getByRole('heading', { level: 1, name: 'Portfolio' })).toBeVisible()
  await expect(page.getByTestId('glance')).toHaveText('You hold nothing right now. Nothing is running.')

  // One sentence and one way on. No empty lists, no empty slips.
  const way = page.locator('.pf-start')
  await expect(way.locator('p')).toHaveText('Write an idea, and it becomes a rule you can replay and start with test money.')
  await expect(way).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.pf-roll, .pf-rules, .exec-receipt')).toHaveCount(0)
  await expect(page.getByText('Holding')).toHaveCount(0)

  // The money that is waiting is the server's own figure, and it is named as test money.
  const book = await readBook(page)
  const cash = book.accounts.find((a) => a.mode === 'Simulation')!.cash
  await expect(simulation(page).locator('.pf-cash')).toHaveText(`${usd(cash)} in cash`)
  await expect(simulation(page)).toContainText('Test money, no exchange')
  await expect(testnet(page)).toContainText('No testnet fills yet')
  await expect(page.locator('.pf-terms')).toContainText('Everything here is test money, never real money.')
  expect(await overflowX(page)).toBeLessThanOrEqual(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  expect(await overflowX(page)).toBeLessThanOrEqual(0)

  await way.getByRole('link', { name: 'Write an idea' }).click()
  await expect(page).toHaveURL(/\/home$/)
})

test('after a simulated buy, the first screen at 1280x720 holds the cash, the holding, the running rule and the receipt', async ({ page }) => {
  test.setTimeout(180_000)
  await signUp(page)
  const { strategy } = await simulatedBuy(page)
  const to = `/strategy/${strategy.strategy_id}`

  await page.setViewportSize({ width: 1280, height: 720 })
  // The page's own reading of the portfolio, so what is on screen is compared with exactly what the server sent it.
  const seen: { book: Book | null } = { book: null }
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/api/portfolio' && response.ok()) void response.json().then((body: Book) => { seen.book = body }, () => {})
  })
  await page.goto('/portfolio')
  const held = simulation(page).getByRole('region', { name: 'Open positions, Simulation' }).locator('.pf-held')
  const rule = page.getByRole('region', { name: 'Running strategies' }).locator('li')
  const slip = page.getByRole('region', { name: 'Latest receipts' }).locator('.exec-receipt')
  await expect(held).toHaveCount(1)
  await expect(rule).toHaveCount(1)
  await expect(slip).toHaveCount(1)

  await test.step('everything asked for is on the first screen, without scrolling', async () => {
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    for (const part of [page.getByTestId('glance'), simulation(page).locator('.pf-cash'), testnet(page), held, rule, slip]) await expect(part).toBeInViewport({ ratio: 1 })
    expect(await overflowX(page)).toBeLessThanOrEqual(0)
  })

  await test.step('every figure is the server\u2019s own', async () => {
    await expect(async () => {
      const book = seen.book!
      const account = book.accounts.find((a) => a.mode === 'Simulation')!
      const position = book.positions.find((p) => p.open && p.strategy_id === strategy.strategy_id)!
      const quick = { timeout: 1_500 }
      await expect(simulation(page).locator('.pf-cash')).toHaveText(`${usd(account.cash)} in cash`, quick)
      await expect(simulation(page).locator('.pf-pairs')).toContainText(`Realised result${money(account.realized)}`, quick)
      await expect(simulation(page).locator('.pf-pairs')).toContainText(`Fees paid${money(account.fees)}`, quick)
      await expect(simulation(page).locator('.pf-pairs')).toContainText('Running1 strategy', quick)
      await expect(held.locator('.pf-held-title')).toHaveText(`Long ${position.quantity} ${position.symbol}`, quick)
      await expect(figure(held, 'Entry price')).toHaveText(usd(position.price), quick)
      // A price the server has not checked yet is said to be so, and never filled in.
      await expect(figure(held, 'Mark price')).toHaveText(position.mark === undefined ? 'Not checked yet' : new RegExp(`^${usd(position.mark).replace(/[$.]/g, '\\$&')}( at \\d\\d:\\d\\d UTC)?$`), quick)
      await expect(figure(held, 'Unrealised result')).toHaveText(position.unrealized === undefined ? 'Not checked yet' : money(position.unrealized), quick)
      await expect(figure(held, 'Opened')).toHaveText(utcMinute(position.opened_at), quick)
      const fill = book.fills[0]!
      await expect(slip.locator('.exec-receipt-line')).toHaveText(`Bought ${fill.quantity} ${fill.symbol} at ${usd(fill.price)}`, quick)
      await expect(slip).toContainText(fill.oid, quick)
    }).toPass({ timeout: 30_000 })
    await expect(page.getByTestId('glance')).toHaveText(/^You hold 0\.\d+ ETH in the simulation\. One strategy is running\.$/)
  })

  await test.step('the holding names the strategy that opened it, with that strategy\u2019s signature, and links to it', async () => {
    const link = held.getByRole('link')
    await expect(link).toHaveAttribute('href', to)
    await expect(link).toContainText('Buy $20 of ETH right away.')
    await expect(link.locator('svg.signature[data-matter="ink"] path')).toHaveAttribute('d', /^M/)
    // The same strategy, the same stroke: the running rule carries the signature its holding does.
    const stroke = await link.locator('svg.signature path').getAttribute('d')
    await expect(rule.locator('svg.signature path')).toHaveAttribute('d', stroke!)
    await expect(rule.getByRole('link')).toHaveAttribute('href', to)
    await expect(rule).toContainText('Filled. Position open.')
    await expect(rule).toContainText(/Holding 0\.\d+ ETH\. Sell after .+, by \d\d:\d\d UTC( on \d{4}-\d\d-\d\d)? at the latest\./)
    await expect(rule.locator('.mark[data-kind="simulated"]')).toHaveText('Simulation')
    await expect(slip.getByText('Simulated fill')).toBeVisible()
    await expect(slip).toContainText(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/)
    await expect(slip.getByRole('link', { name: 'Open the strategy' })).toHaveAttribute('href', to)
  })

  await test.step('the simulation and the testnet are two named accounts, and the page says it is test money', async () => {
    await expect(simulation(page).getByRole('heading', { level: 2 })).toHaveText('Simulation')
    await expect(simulation(page)).toContainText('Test money, no exchange')
    await expect(testnet(page).getByRole('heading', { level: 2 })).toHaveText('Hyperliquid testnet')
    await expect(testnet(page)).toContainText('Test funds on an exchange test network')
    // The simulation's money is never shown under the testnet's name.
    if (seen.book!.accounts.some((a) => a.mode === 'Testnet')) await expect(testnet(page)).toContainText('net from your testnet fills')
    else {
      await expect(testnet(page)).toContainText('No testnet fills yet')
      await expect(testnet(page).locator('.pf-cash')).toHaveCount(0)
    }
    expect(await simulation(page).evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('dashed')
    expect(await testnet(page).evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('solid')
    await expect(page.locator('.pf-terms')).toHaveText('Everything here is test money, never real money. The simulation and the testnet are two separate ledgers, each with its own mark. Times are UTC.')
    await expect(page.locator('.pf-limit')).toContainText('Every open position is listed. Fills and orders are the most recent 100 of each.')
    // Nothing drawn here could be taken for a price history: the only drawings are marks and signatures.
    await expect(page.locator('main.pf svg:not(.signature):not(.exec-stamp):not(.mark svg)')).toHaveCount(0)
  })

  await test.step('headings run in order and the keyboard walks the page in reading order, with a visible focus', async () => {
    const levels = await page.locator('main.pf').locator('h1, h2, h3').evaluateAll((hs) => hs.map((h) => Number(h.tagName[1])))
    expect(levels[0]).toBe(1)
    expect(levels.every((level, i) => i === 0 || level <= levels[i - 1]! + 1)).toBe(true)
    const stops = [held.getByRole('link'), rule.getByRole('link'), slip.locator('summary'), slip.getByRole('link', { name: 'Open the strategy' })]
    await stops[0]!.focus()
    for (const [i, stop] of stops.entries()) {
      if (i > 0) await page.keyboard.press('Tab')
      await expect(stop).toBeFocused()
      if (i > 0) expect(await stop.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle === 'solid' && parseFloat(getComputedStyle(el).outlineWidth) >= 2)).toBe(true)
    }
    // Enter on the receipt's own control opens its order ids, without leaving the page.
    await stops[2]!.focus()
    await page.keyboard.press('Enter')
    await expect(slip.locator('.exec-ids')).toHaveAttribute('open', '')
    await expect(slip.locator('.exec-ids dl')).toContainText('Client order id')
  })

  await test.step('nothing scrolls sideways at 1440x900 either, and the ledger uses the width', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    expect(await overflowX(page)).toBeLessThanOrEqual(0)
    for (const part of [simulation(page).locator('.pf-cash'), held, rule, slip]) await expect(part).toBeInViewport({ ratio: 1 })
    const right = await page.locator('.pf-roll').evaluate((el) => el.getBoundingClientRect().right)
    expect(right).toBeGreaterThan(1300)
  })

  await test.step('the name of a running rule leads to its strategy', async () => {
    await rule.getByRole('link').click()
    await expect(page).toHaveURL(new RegExp(`${to}$`))
  })
})

test('a fill that arrives while the page is open and scrolled away is brought into view and stamped once', async ({ page }) => {
  test.setTimeout(180_000)
  await watchStamps(page)
  await signUp(page)
  // One rule is already waiting, so the ledger is on the page before anything fills.
  let waiting = await draft(page, 'If ETH drops 3% today, buy $100 of it.', ['Simulation', 'UTC open'])
  waiting = await apiFromPage<Strategy>(page, 'POST', `/api/strategies/${waiting.strategy_id}/versions`, { ...ref(waiting), patch: { entry: { op: 'drop', value: 40 } } })
  await replay(page, waiting)
  await start(page, waiting)
  const buy = await draft(page, 'Buy $20 of ETH now', ['Simulation'])
  await replay(page, buy)

  // A window this low puts the foot of the page a full screen below the slips.
  await page.setViewportSize({ width: 1280, height: 420 })
  await page.goto('/portfolio')
  const row = page.getByRole('region', { name: 'Running strategies' }).locator('li')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Watching the price.')
  await expect(row).toContainText(/% away from your line of \$/)
  await expect(page.getByRole('region', { name: 'Latest receipts' })).toContainText('None yet.')
  const before = (await readBook(page)).accounts.find((a) => a.mode === 'Simulation')!.cash
  await expect(simulation(page).locator('.pf-cash')).toHaveText(`${usd(before)} in cash`)
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(page.locator('.pf-roll h2')).not.toBeInViewport()
  expect(await stamped(page)).toEqual([])

  await start(page, buy)
  const slip = page.locator('.pf-roll .exec-receipt')
  await expect(slip).toHaveCount(1, { timeout: 60_000 })
  await expect(slip).toBeInViewport({ ratio: 0.6 })
  await expect(slip.getByText('Simulated fill')).toBeVisible()
  const book = await readBook(page)
  const fill = book.fills[0]!
  await expect.poll(() => stamped(page)).toEqual([fill.oid])
  // The position is there with the server's quantity, and the cash ends on the server's figure.
  const held = simulation(page).getByRole('region', { name: 'Open positions' }).locator('.pf-held')
  await expect(held.locator('.pf-held-title')).toHaveText(`Long ${fill.quantity} ${fill.symbol}`)
  await expect(async () => {
    const now = (await readBook(page)).accounts.find((a) => a.mode === 'Simulation')!.cash
    await expect(simulation(page).locator('.pf-cash')).toHaveText(`${usd(now)} in cash`, { timeout: 2_000 })
  }).toPass({ timeout: 20_000 })
  expect(Number(book.accounts.find((a) => a.mode === 'Simulation')!.cash)).toBeLessThan(Number(before))
  await expect(page.getByRole('region', { name: 'Running strategies' }).locator('li')).toHaveCount(2)

  // Once the moment has passed the mark is gone, and opening the page again does not stamp it a second time.
  await expect(slip).not.toHaveAttribute('data-arrived', /./, { timeout: 15_000 })
  expect(await stamped(page)).toEqual([fill.oid])
  await page.reload()
  await expect(page.locator('.pf-roll .exec-receipt')).toHaveCount(1)
  await expect(page.locator('.pf-roll .exec-receipt')).not.toHaveClass(/exec-landed|m-wash/)
  expect(await stamped(page)).toEqual([])
})

test('an order being checked with the venue is said to be so, never as filled or failed, and is read again', async ({ page }) => {
  test.setTimeout(150_000)
  await signUp(page)
  let waiting = await draft(page, 'If ETH drops 3% today, buy $100 of it.', ['Simulation', 'UTC open'])
  waiting = await apiFromPage<Strategy>(page, 'POST', `/api/strategies/${waiting.strategy_id}/versions`, { ...ref(waiting), patch: { entry: { op: 'drop', value: 40 } } })
  await replay(page, waiting)
  await start(page, waiting)

  // Staged: the development server settles a simulated order at once, so an order whose answer never arrived is
  // added to what the server really sent. Everything else on the page is the server's own.
  const lost = {
    strategy_id: waiting.strategy_id, version: waiting.version, mode: 'Simulation', side: 'buy', symbol: 'ETH', cloid: '0xstagedorderbeingchecked', amount: '100',
    quantity: null, expiry: null, reduce_only: false, status: 'RECONCILING', time: Math.floor(Date.now() / 1000) - 30, reason: 'drop',
    reconciliation_started_at: Math.floor(Date.now() / 1000) - 20, last_checked_at: null, reconciliation_resolved_at: null,
  }
  const reads: number[] = []
  await page.route('**/api/portfolio', async (route) => {
    const response = await route.fetch()
    const book = await response.json() as Book
    reads.push(Date.now())
    await route.fulfill({ response, json: { ...book, orders: [...book.orders, lost] } })
  })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/portfolio')

  const out = simulation(page).getByRole('region', { name: 'Open orders, Simulation' })
  await expect(out.getByRole('heading', { level: 3 })).toHaveText('Orders still out')
  await expect(out.locator('.pf-held-title')).toHaveText('Buy $100 of ETH')
  await expect(figure(out, 'State')).toHaveText('Checking with the venue. Not checked yet.')
  await expect(figure(out, 'Sent')).toHaveText(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/)
  await expect(figure(out, 'Client order id')).toHaveText(lost.cloid)
  await expect(out.getByRole('link')).toHaveAttribute('href', `/strategy/${waiting.strategy_id}`)
  const row = page.getByRole('region', { name: 'Running strategies' }).locator('li')
  await expect(row).toContainText('Checking with the venue.')
  await expect(page.locator('main.pf')).not.toContainText(/Filled|Rejected|Not sent/)
  await expect(page.locator('.exec-receipt')).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(0)

  // While it is unknown the portfolio is read again every five seconds; left alone it would be read every twenty.
  const from = reads.length
  await expect.poll(() => reads.length - from, { timeout: 16_000 }).toBeGreaterThanOrEqual(2)
})

test.describe('with reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } })

  test('an arriving fill is simply there, with the server\u2019s figures and nothing moving', async ({ page }) => {
    test.setTimeout(150_000)
    await watchStamps(page)
    await signUp(page)
    const buy = await draft(page, 'Buy $20 of ETH now', ['Simulation'])
    await replay(page, buy)
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto('/portfolio')
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
    await expect(page.locator('.pf-start')).toBeVisible()

    await start(page, buy)
    const slip = page.locator('.pf-roll .exec-receipt')
    await expect(slip).toHaveCount(1, { timeout: 60_000 })
    await expect(slip).toBeInViewport({ ratio: 1 })
    expect(await moving(page)).toBe(0)
    expect(await slip.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
    expect(await slip.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none')
    const book = await readBook(page)
    await expect(simulation(page).locator('.pf-cash')).toHaveText(`${usd(book.accounts.find((a) => a.mode === 'Simulation')!.cash)} in cash`)
    await expect(simulation(page).locator('.pf-held-title')).toHaveText(`Long ${book.fills[0]!.quantity} ETH`)
    // It is still marked as an arrival, once; it just does not move.
    await expect.poll(() => stamped(page)).toEqual([book.fills[0]!.oid])
    // The signature is drawn whole, not written.
    await expect(simulation(page).locator('svg.signature path')).toHaveAttribute('d', /^M/)
    expect(await moving(page)).toBe(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
