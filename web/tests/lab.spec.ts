import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'

interface Question { field: string; options: string[] }
interface Idea { idea_id: string; question: Question | null }
interface Draft { strategy_id: string; version: number; status: string; plan: Record<string, unknown> & { amount: string; mode: string } }
interface Bundle { strategy: Draft; backtest: { trades: { side: string; quantity: string; reason: string }[]; drawdown_time?: number | null } | null }
interface Compared { initial_capital: string; comparisons: Record<string, { profit_loss: string; patch: Record<string, unknown> }> }
interface View { investor: string; question: string; summary: string; counterargument: string }

const rid = () => `e2e-${Math.random().toString(36).slice(2, 12)}`
const MONEY = /[+\u2212]?\$\d/
const SLOW = { timeout: 40_000 }

// The development server reloads the page when another file changes; a click on something a reload
// removed then fails here, within this time, instead of holding the whole run until the test ends.
test.use({ actionTimeout: 45_000 })

/** Builds a strategy through the API: the idea, an answer to every question, the proposal and its 30-day replay. */
async function draft(page: Page, mode = 'Simulation'): Promise<Draft> {
  let idea = await apiFromPage<Idea>(page, 'POST', '/api/ideas', { text: 'If ETH drops 3% today, buy $100 of it.', request_id: rid() })
  for (let i = 0; idea.question && i < 8; i++) {
    const q = idea.question
    idea = await apiFromPage<Idea>(page, 'POST', `/api/ideas/${idea.idea_id}/answers`, { request_id: rid(), field: q.field, answer: q.options.find((o) => o.includes(mode)) ?? q.options[0]! })
  }
  const made = await apiFromPage<{ strategies: Draft[] }>(page, 'POST', `/api/ideas/${idea.idea_id}/strategies`, { request_id: rid() })
  const strategy = made.strategies[0]!
  await apiFromPage(page, 'POST', `/api/strategies/${strategy.strategy_id}/backtest`, { request_id: rid(), strategy_id: strategy.strategy_id, version: strategy.version, days: 30 })
  return strategy
}

/** Opens the page and hands back what the comparison endpoint answered, to hold the page against it. */
async function openLab(page: Page, id: string): Promise<Compared> {
  const answered = page.waitForResponse((r) => r.url().endsWith(`/api/strategies/${id}/compare`) && r.status() === 200, SLOW)
  await page.goto(`/strategy/${id}/lab`)
  return (await (await answered).json()) as Compared
}

test('a draft is raced, questioned and stressed with the figures the server sent', async ({ page }) => {
  // One visit walks the whole page, three server answers included.
  test.slow()
  await signUp(page)
  const strategy = await draft(page)
  const id = strategy.strategy_id

  const council = page.waitForResponse((r) => r.url().endsWith(`/api/strategies/${id}/council`) && r.status() === 200, SLOW)
  const compared = await openLab(page, id)
  await expect(page.getByRole('heading', { name: 'Challenge this strategy' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to your strategy' })).toHaveAttribute('href', `/strategy/${id}`)
  await expect(page.locator('.lab-plan')).toContainText('ETH')
  await expect(page.locator('.lab-status')).toContainText('Version 1')

  // Before anything runs, every rule the server compared leaves the one knot as a pencil strand, and nothing is concluded.
  const figure = page.locator('.lab-figure')
  const stage = figure.locator('.uni')
  const names = Object.keys(compared.comparisons)
  expect(names.length).toBeGreaterThanOrEqual(4)
  await expect(figure).toHaveAttribute('data-race', 'ready', SLOW)
  await expect(stage).toHaveAttribute('data-head', 'start')
  await expect(stage.locator('.uni-pencils [data-matter="pencil"]')).toHaveCount(names.length)
  await expect(page.locator('.lab-verdict')).toBeEmpty()

  // The reader can take the playhead before any run: it is then held part of the way, with nothing concluded.
  const scrub = page.getByRole('slider', { name: 'Moment in the replay' })
  await scrub.focus()
  await page.keyboard.press('ArrowRight')
  await expect(figure).toHaveAttribute('data-race', 'paused')
  await expect(stage).toHaveAttribute('data-head', 'mid')
  await expect(page.locator('.lab-verdict')).toBeEmpty()
  // Every step is one click: choose a speed and carry on. The strands hold as ink and the verdict arrives.
  await page.getByRole('button', { name: '4\u00d7 speed' }).click()
  await expect(page.getByRole('button', { name: '4\u00d7 speed' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Carry on' }).click()
  await expect(figure).toHaveAttribute('data-race', 'done', SLOW)
  await expect(stage).toHaveAttribute('data-head', 'end')
  await expect(page.locator('.lab-verdict')).toHaveText(/Your plan was not the best of these|did (no )?better than your plan/)
  await expect(page.getByText('Replay, not a trade.').first()).toBeVisible()
  await expect(stage.locator('.uni-inks .uni-strand.yours[data-matter="ink"]')).toHaveCount(1)
  await expect(stage.locator('.uni-pencils')).toBeHidden()

  // Every rule the server compared has a row in the table under the stage, and each row leads with the server's own dollars.
  await page.getByText('The same results as a table').click()
  const table = page.getByRole('region', { name: 'Results of each rule' })
  await expect(table.locator('tbody tr')).toHaveCount(names.length)
  for (const name of names) {
    const row = table.locator(`tr[data-rule="${name}"]`)
    const sent = Number(compared.comparisons[name]!.profit_loss)
    await expect(row.locator('td').nth(1)).toHaveText(MONEY)
    await expect(row.locator('td').nth(1)).toContainText(`$${Math.abs(sent).toFixed(2)}`)
  }
  await expect(table.locator('tr[data-rule="Current"]')).toContainText('Your plan')

  // Each strand carries its name; hiding a rule removes its strand and its name, showing it brings both back.
  const name = names.find((n) => n !== 'Current')!
  const other = table.locator(`tr[data-rule="${name}"]`)
  const strand = stage.locator(`.uni-inks .uni-strand[data-series="${name}"]`)
  await expect(strand).toHaveClass(/other/)
  await expect(stage.locator(`.uni-tag[data-label="${name}"]`)).toContainText(name)
  await other.getByRole('checkbox').uncheck()
  await expect(strand).toHaveCount(0)
  await expect(stage.locator(`.uni-tag[data-label="${name}"]`)).toHaveCount(0)
  await other.getByRole('checkbox').check()
  await expect(strand).toHaveClass(/other/)

  // Pulling a strand forward makes it the main line and opens what it would mean beside it; the others fall back.
  const pull = stage.getByRole('button', { name: `Pull ${name} forward` })
  await pull.focus()
  await page.keyboard.press('Enter')
  await expect(strand).toHaveClass(/main/)
  await expect(stage.locator('.uni-inks .uni-strand.main')).toHaveCount(1)
  const panel = stage.locator('.uni-panel')
  await expect(panel).toContainText(name)
  const sentPnl = Number(compared.comparisons[name]!.profit_loss)
  await expect(panel.locator('.uni-panel-figure')).toContainText(`$${Math.abs(sentPnl).toFixed(2)}`)
  await expect(panel).toContainText('Replay, not a trade.')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  // One playhead reads every strand at the same moment, from the keyboard as well.
  const end = Number(await scrub.getAttribute('aria-valuemax'))
  await expect(scrub).toHaveAttribute('aria-valuenow', String(end))
  await scrub.focus()
  await page.keyboard.press('Home')
  await expect(scrub).toHaveAttribute('aria-valuenow', '0')
  await expect(scrub).toHaveAttribute('aria-valuetext', /UTC\. .*Your plan \$10,000\.00/)
  await expect(stage).toHaveAttribute('data-head', 'start')
  await page.keyboard.press('ArrowRight')
  await expect(stage).toHaveAttribute('data-head', 'mid')
  await page.getByRole('button', { name: 'Back to the end' }).click()
  await expect(stage).toHaveAttribute('data-head', 'end')

  // The plan's own fills and its deepest moment are one click each, in the figures of its saved replay.
  const saved = (await apiFromPage<Bundle>(page, 'GET', `/api/strategies/${id}`)).backtest
  const fills = saved?.trades ?? []
  expect(fills.length).toBeGreaterThan(0)
  await expect(stage.locator('.uni-fill')).toHaveCount(fills.length)
  const said = page.locator('.uni-moment')
  await expect(said).toHaveCount(0)
  await page.getByRole('button', { name: 'the next fill of your plan' }).click()
  await expect(stage).toHaveAttribute('data-head', 'mid')
  await expect(said).toContainText('Simulated fill of your plan.')
  await expect(said).toContainText(`${fills[0]!.side === 'sell' ? 'Sold' : 'Bought'} ${fills[0]!.quantity} ETH`)
  await expect(said).toContainText(fills[0]!.reason)
  if (saved?.drawdown_time != null) {
    await page.getByRole('button', { name: 'its largest drawdown' }).click()
    await expect(said).toContainText('furthest below its earlier high')
  }
  await page.getByRole('button', { name: 'Back to the end' }).click()
  await expect(said).toHaveCount(0)

  // Changes the run did not include wait at the knot; opening one shows the change and the way to take it.
  const buds = stage.locator('.uni-bud')
  await expect(buds.first()).toBeVisible(SLOW)
  await buds.first().click()
  await expect(panel.locator('.lab-diff')).toBeVisible()
  await expect(panel.getByRole('button', { name: /Try this change/ })).toBeVisible()
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(panel).toHaveCount(0)

  // The council: a seat for every method, the server's views first, and one method speaking at a time.
  const views = ((await (await council).json()) as { views: View[] }).views
  await expect(page.getByRole('heading', { name: 'Change my mind' })).toBeVisible()
  const room = page.locator('.council')
  await expect(room.locator('.council-seat')).toHaveCount(7, SLOW)
  await expect(room.locator('.council-seat:not(.is-empty):not(.is-example)')).toHaveCount(views.length)
  await expect(room.locator('.council-seat.is-example')).toHaveCount(7 - views.length)
  await expect(room.locator('.council-seat.is-speaking')).toContainText(views[0]!.investor)
  const voice = room.locator('.council-voice:not(.is-example)')
  await expect(voice.locator('.ana-ask')).toHaveText(views[0]!.question)
  await expect(voice).toContainText(views[0]!.summary)
  await expect(voice).toContainText(views[0]!.counterargument)
  await expect(voice).toContainText(/Written by (fixed rules|the language model)/)
  await expect(voice).toContainText('These are not')
  // Its mark on the reader's line is pencil, and stays pencil.
  await room.locator('.council-table').scrollIntoViewIfNeeded()
  const mark = room.locator('.council-mark:not(.is-leaving)')
  await expect(mark).toHaveCount(1)
  await expect(mark.locator('.council-stroke').first()).toHaveAttribute('data-matter', 'pencil')
  const hand = await mark.getAttribute('data-hand')
  // Turning the table brings the next method round, with a mark in a different hand.
  if (views.length > 1) {
    await page.getByRole('button', { name: 'Turn the table' }).click()
    await expect(room.locator('.council-seat.is-speaking')).not.toContainText(views[0]!.investor)
    await expect(voice.locator('.ana h2')).not.toContainText(views[0]!.investor)
    await expect(room.locator('.council-mark')).toHaveCount(1)
    await expect(mark).not.toHaveAttribute('data-hand', hand!)
  }
  // A seat the server sent no view for asks a preset example: marked as illustrative, with no figure and nothing to take.
  const example = room.locator('.council-seat.is-example button').first()
  if (await example.count()) {
    await example.click()
    const preset = room.locator('.council-voice.is-example')
    await expect(preset).toContainText('Illustrative data')
    await expect(preset.locator('.ana-ask')).not.toHaveText(/[\d$%]/)
    await expect(room.getByRole('button', { name: /Try this change/ })).toHaveCount(0)
    await expect(room.locator('.council-mark')).toHaveCount(1)
    // The server's own view comes back when its portrait is asked.
    await room.locator('.council-seat:not(.is-example):not(.is-empty) button').first().click()
    await expect(voice.locator('.ana-ask')).toHaveText(views[0]!.question)
  }

  // Stress: the marker rests only on moves the server worked out.
  const marker = page.getByRole('slider', { name: /If the price of ETH moved by/ })
  await expect(marker).toBeVisible(SLOW)
  const before = Number(await marker.getAttribute('aria-valuenow'))
  await marker.focus()
  await page.keyboard.press('ArrowLeft')
  const after = Number(await marker.getAttribute('aria-valuenow'))
  expect(after).toBeLessThan(before)
  await expect(page.locator('.lab-say')).toContainText(`${Math.abs(after)}%`)
  await expect(page.locator('.lab-say .lab-outcome')).toHaveText(/\$\d/)
})

test('taking a change saves the next version with exactly the patch the server sent', async ({ page }) => {
  await signUp(page)
  const strategy = await draft(page)
  const id = strategy.strategy_id

  const compared = await openLab(page, id)
  const stage = page.locator('.lab-figure .uni')
  await expect(page.locator('.lab-figure')).toHaveAttribute('data-race', 'ready', SLOW)
  // An alternative the server sent a real change for is pulled forward from the keyboard.
  const title = Object.keys(compared.comparisons).find((n) => n !== 'Current' && Object.keys(compared.comparisons[n]!.patch).length > 0)
  test.skip(!title, 'The server sent no alternative that changes the plan.')
  const sent = compared.comparisons[title!]!
  await stage.getByRole('button', { name: `Pull ${title} forward` }).focus()
  await page.keyboard.press('Enter')
  const panel = stage.locator('.uni-panel')
  await expect(panel).toContainText(title!)

  const saved = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/api/strategies/${id}/versions`))
  await panel.getByRole('button', { name: /Try this change/ }).click()
  const body = (await saved).postDataJSON() as { strategy_id: string; version: number; patch: unknown }
  expect(body.patch).toEqual(sent.patch)
  expect(body.strategy_id).toBe(id)
  expect(body.version).toBe(1)

  // Back on the strategy, now at version 2, with the patched fields in the plan.
  await expect(page).toHaveURL(new RegExp(`/strategy/${id}$`))
  const after = await apiFromPage<Bundle>(page, 'GET', `/api/strategies/${id}`)
  expect(after.strategy.version).toBe(2)
  expect(after.strategy.status).not.toBe('ACTIVE')
  for (const [field, value] of Object.entries(sent.patch)) {
    if (value === null || typeof value !== 'object') expect(after.strategy.plan[field]).toEqual(value)
    else expect(after.strategy.plan[field]).toMatchObject(value as Record<string, unknown>)
  }

  // The page then speaks about version 2.
  await page.goto(`/strategy/${id}/lab`)
  await expect(page.locator('.lab-status')).toContainText('Version 2')
})

test('with reduced motion the race is shown settled, with nothing to replay', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUp(page)
  const strategy = await draft(page)

  await page.goto(`/strategy/${strategy.strategy_id}/lab`)
  const figure = page.locator('.lab-figure')
  // The strands never run: from the moment they exist they are whole, in ink, and the verdict is there.
  await expect(figure.locator('.uni-inks .uni-strand.yours[data-matter="ink"]')).toHaveCount(1, SLOW)
  await expect(figure).toHaveAttribute('data-race', 'done')
  await expect(figure.locator('.uni')).toHaveAttribute('data-head', 'end')
  await expect(figure.locator('.uni-pencils')).toBeHidden()
  await expect(page.locator('.lab-verdict > span')).not.toHaveClass(/m-rise/)
  await expect(page.locator('.lab-verdict')).toHaveText(/your plan/i)
  await expect(page.getByRole('button', { name: 'Run the 30 days' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Run it again' })).toHaveCount(0)
  // A method's mark is there whole as well, without being drawn.
  const room = page.locator('.council')
  await room.locator('.council-table').scrollIntoViewIfNeeded()
  await expect(room.locator('.council-mark .council-stroke').first()).toBeVisible(SLOW)
})

test('a running strategy can be challenged but not changed from here', async ({ page }) => {
  await signUp(page)
  // Simulation needs nothing from the testnet, so the strategy can be started in any environment.
  const strategy = await draft(page)
  const id = strategy.strategy_id
  const started = await apiFromPage<Draft>(page, 'POST', `/api/strategies/${id}/activate`, {
    request_id: rid(), strategy_id: id, version: strategy.version, confirmed_version: strategy.version, idempotency_key: `e2e-${rid()}`,
  })
  expect(started.status).toBe('ACTIVE')

  const compared = await openLab(page, id)
  await expect(page.locator('.lab-figure')).toHaveAttribute('data-race', 'ready', SLOW)
  // One line at the top says this is the rule on today's window, not the frozen replay that was confirmed.
  await expect(page.locator('.lab-fresh')).toContainText('replay that is now frozen')
  // A strand can still be pulled forward and read, but it says why it cannot be taken.
  const title = Object.keys(compared.comparisons).find((n) => n !== 'Current' && Object.keys(compared.comparisons[n]!.patch).length > 0)!
  await page.locator('.lab-figure .uni').getByRole('button', { name: `Pull ${title} forward` }).click()
  const panel = page.locator('.uni-panel')
  await expect(panel).toContainText(title)
  await expect(panel).toContainText('a running version cannot be changed')
  await expect(page.locator('.council-change').first()).toBeVisible(SLOW)
  await expect(page.getByRole('button', { name: /Try this change/ })).toHaveCount(0)
})

test('a strategy that does not exist says so and offers a way out', async ({ page }) => {
  await signUp(page)
  await page.goto('/strategy/not-a-real-strategy/lab')
  await expect(page.getByRole('alert')).toContainText('This strategy could not be found')
  await expect(page.getByRole('link', { name: 'Go to your strategies' })).toBeVisible()
})
