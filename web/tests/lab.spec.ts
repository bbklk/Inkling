import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'

interface Question { field: string; options: string[] }
interface Idea { idea_id: string; question: Question | null }
interface Draft { strategy_id: string; version: number; status: string; plan: Record<string, unknown> & { amount: string; mode: string } }
interface Bundle { strategy: Draft }
interface Compared { initial_capital: string; comparisons: Record<string, { profit_loss: string; patch: Record<string, unknown> }> }

const rid = () => `e2e-${Math.random().toString(36).slice(2, 12)}`
const MONEY = /[+\u2212]?\$\d/
const SLOW = { timeout: 40_000 }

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

  const compared = await openLab(page, id)
  await expect(page.getByRole('heading', { name: 'Challenge this strategy' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to your strategy' })).toHaveAttribute('href', `/strategy/${id}`)
  await expect(page.locator('.lab-plan')).toContainText('ETH')
  await expect(page.locator('.lab-status')).toContainText('Version 1')

  // The race settles on its own and the verdict is said once it has.
  const figure = page.locator('.lab-figure')
  await expect(figure).toHaveAttribute('data-race', 'done', SLOW)
  await expect(page.locator('.lab-verdict')).toHaveText(/Your plan was not the best of these|did (no )?better than your plan/)
  await expect(page.getByText('Replay, not a trade.').first()).toBeVisible()

  // Every rule the server compared has a row, and each row leads with the server's own dollars.
  const table = page.getByRole('region', { name: 'Results of each rule' })
  const names = Object.keys(compared.comparisons)
  expect(names.length).toBeGreaterThanOrEqual(4)
  await expect(table.locator('tbody tr')).toHaveCount(names.length)
  for (const name of names) {
    const row = table.locator(`tr[data-rule="${name}"]`)
    const sent = Number(compared.comparisons[name]!.profit_loss)
    await expect(row.locator('td').nth(1)).toHaveText(MONEY)
    await expect(row.locator('td').nth(1)).toContainText(`$${Math.abs(sent).toFixed(2)}`)
  }
  await expect(table.locator('tr[data-rule="Current"]')).toContainText('Your plan')

  // Each line is named where it ends; hiding a rule removes its line and its name, showing it brings both back.
  const chart = page.locator('.lab-chart')
  await expect(chart.locator('.lab-line.current')).toHaveCount(1)
  const name = names.find((n) => n !== 'Current')!
  const other = table.locator(`tr[data-rule="${name}"]`)
  await expect(chart.locator(`.lab-lines .lab-line[data-series="${name}"]`)).toHaveClass(/pencil/)
  await expect(chart.locator(`.lab-end[data-label="${name}"]`)).toContainText(name)
  await other.getByRole('checkbox').uncheck()
  await expect(chart.locator(`.lab-lines .lab-line[data-series="${name}"]`)).toHaveCount(0)
  await expect(chart.locator(`.lab-end[data-label="${name}"]`)).toHaveCount(0)
  await other.getByRole('checkbox').check()
  await expect(chart.locator(`.lab-lines .lab-line[data-series="${name}"]`)).toHaveClass(/pencil/)

  // Picking an alternative inks its line and says what it would change; the others stay pencil.
  await other.getByRole('button', { name: `Highlight ${name}` }).click()
  await expect(chart.locator(`.lab-lines .lab-line[data-series="${name}"]`)).toHaveClass(/ink/)
  await expect(chart.locator('.lab-lines .lab-line.ink')).toHaveCount(1)
  await expect(page.locator('.lab-picked')).toContainText(name)
  await other.getByRole('button', { name: `Highlight ${name}` }).click()
  await expect(page.locator('.lab-picked')).toHaveCount(0)

  // One playhead reads every line at the same moment, from the keyboard as well.
  const scrub = page.getByRole('slider', { name: 'Moment in the replay' })
  const end = Number(await scrub.getAttribute('aria-valuemax'))
  await expect(scrub).toHaveAttribute('aria-valuenow', String(end))
  await scrub.focus()
  await page.keyboard.press('Home')
  await expect(scrub).toHaveAttribute('aria-valuenow', '0')
  await expect(scrub).toHaveAttribute('aria-valuetext', /UTC\. .*Your plan \$10,000\.00/)
  await expect(chart.locator('.lab-head')).toHaveCount(1)
  await page.getByRole('button', { name: 'Back to the end' }).click()
  await expect(chart.locator('.lab-head')).toHaveCount(0)

  // The case against: one objection, labelled as a method and never as a person speaking.
  await expect(page.getByRole('heading', { name: 'Change my mind' })).toBeVisible()
  const against = page.locator('.lab-against')
  await expect(against.locator('.lab-claim')).not.toBeEmpty(SLOW)
  await expect(against.locator('.lab-who')).toContainText(/Written by (fixed rules|the language model)/)
  await expect(against.locator('.lab-who')).toContainText('these are not')
  await expect(against.locator('.lab-objection-note .ana')).toHaveCount(1)
  // Another method takes the leading place when asked.
  const others = against.locator('.lab-other')
  if (await others.count()) {
    const who = (await others.first().locator('.lab-other-who').innerText()).replace(/,.*$/, '')
    await others.first().click()
    await expect(against.locator('.lab-who')).toContainText(who)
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

  // Ways to improve: at most three in the open, each a change with a way to take it.
  await expect(page.getByRole('heading', { name: 'Make it better' })).toBeVisible()
  const changes = page.locator('.lab-better > .lab-changes > .lab-change')
  expect(await changes.count()).toBeGreaterThan(0)
  expect(await changes.count()).toBeLessThanOrEqual(3)
  for (const change of await changes.all()) {
    await expect(change.locator('.lab-diff')).toBeVisible()
    await expect(change.getByRole('button', { name: /Try this change/ })).toBeVisible()
  }
})

test('taking a change saves the next version with exactly the patch the server sent', async ({ page }) => {
  await signUp(page)
  const strategy = await draft(page)
  const id = strategy.strategy_id

  const compared = await openLab(page, id)
  await expect(page.locator('.lab-figure')).toHaveAttribute('data-race', 'done', SLOW)
  // The first change listed comes from the race when an alternative did better; its title is that rule's name.
  const change = page.locator('.lab-better > .lab-changes > .lab-change').first()
  await expect(change).toBeVisible(SLOW)
  const title = (await change.getAttribute('data-change'))!
  const sent = compared.comparisons[title]
  test.skip(!sent, 'No alternative ended ahead of the plan in this window, so the first change is not one from the race.')

  const saved = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/api/strategies/${id}/versions`))
  await change.getByRole('button', { name: /Try this change/ }).click()
  const body = (await saved).postDataJSON() as { strategy_id: string; version: number; patch: unknown }
  expect(body.patch).toEqual(sent!.patch)
  expect(body.strategy_id).toBe(id)
  expect(body.version).toBe(1)

  // Back on the strategy, now at version 2, with the patched fields in the plan.
  await expect(page).toHaveURL(new RegExp(`/strategy/${id}$`))
  const after = await apiFromPage<Bundle>(page, 'GET', `/api/strategies/${id}`)
  expect(after.strategy.version).toBe(2)
  expect(after.strategy.status).not.toBe('ACTIVE')
  for (const [field, value] of Object.entries(sent!.patch)) {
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
  // The lines never run: from the moment they exist they are whole and the verdict is there.
  await expect(figure.locator('.lab-line.current')).toHaveCount(1, SLOW)
  await expect(figure).toHaveAttribute('data-race', 'done')
  await expect(figure.locator('.lab-head')).toHaveCount(0)
  await expect(figure.locator('.lab-lines')).not.toHaveAttribute('clip-path', /.+/)
  await expect(page.locator('.lab-verdict > span')).not.toHaveClass(/lab-pending|m-rise/)
  await expect(page.locator('.lab-verdict')).toHaveText(/your plan/i)
  await expect(page.getByRole('button', { name: 'Run it again' })).toHaveCount(0)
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

  await page.goto(`/strategy/${id}/lab`)
  await expect(page.locator('.lab-figure')).toHaveAttribute('data-race', 'done', SLOW)
  // One line at the top says this is the rule on today's window, not the frozen replay that was confirmed.
  await expect(page.locator('.lab-fresh')).toContainText('replay that is now frozen')
  await expect(page.getByText('a running version cannot be changed').first()).toBeVisible(SLOW)
  await expect(page.locator('.lab-better > .lab-changes > .lab-change').first()).toBeVisible(SLOW)
  await expect(page.getByRole('button', { name: /Try this change/ })).toHaveCount(0)
})

test('a strategy that does not exist says so and offers a way out', async ({ page }) => {
  await signUp(page)
  await page.goto('/strategy/not-a-real-strategy/lab')
  await expect(page.getByRole('alert')).toContainText('This strategy could not be found')
  await expect(page.getByRole('link', { name: 'Go to your strategies' })).toBeVisible()
})
