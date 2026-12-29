import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'

interface Question { field: string; options: string[] }
interface Idea { idea_id: string; question: Question | null }
interface Draft { strategy_id: string; version: number; status: string; plan: { amount: string; mode: string; stop_pct: number | null } }
interface Bundle { strategy: Draft }

const rid = () => `e2e-${Math.random().toString(36).slice(2, 12)}`
const MONEY = /[+\u2212]?\$\d/

/** Builds a strategy through the API: the idea, an answer to every question, the proposal and its 30-day replay. */
async function draft(page: Page, choose: (q: Question) => string = (q) => q.options[0]!): Promise<Draft> {
  let idea = await apiFromPage<Idea>(page, 'POST', '/api/ideas', { text: 'If ETH drops 3% today, buy $100 of it.', request_id: rid() })
  for (let i = 0; idea.question && i < 8; i++) {
    idea = await apiFromPage<Idea>(page, 'POST', `/api/ideas/${idea.idea_id}/answers`, { request_id: rid(), field: idea.question.field, answer: choose(idea.question) })
  }
  const made = await apiFromPage<{ strategies: Draft[] }>(page, 'POST', `/api/ideas/${idea.idea_id}/strategies`, { request_id: rid() })
  const strategy = made.strategies[0]!
  await apiFromPage(page, 'POST', `/api/strategies/${strategy.strategy_id}/backtest`, { request_id: rid(), strategy_id: strategy.strategy_id, version: strategy.version, days: 30 })
  return strategy
}

test('a draft is compared, stressed and reviewed, and a suggested change becomes version 2', async ({ page }) => {
  await signUp(page)
  const strategy = await draft(page)
  const id = strategy.strategy_id
  const amount = Number(strategy.plan.amount)

  await page.goto(`/strategy/${id}/lab`)
  await expect(page.getByRole('heading', { name: 'Challenge this strategy' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to your strategy' })).toHaveAttribute('href', `/strategy/${id}`)
  await expect(page.locator('.lab-plan')).toContainText('ETH')
  await expect(page.locator('.lab-status')).toContainText('Version 1')
  await expect(page.getByText('Replay or hypothetical, never a trade.')).toBeVisible()

  // Compare: the plan and at least three alternatives, each with a result in dollars.
  const table = page.getByRole('region', { name: 'Results of each rule' })
  const rows = table.locator('tbody tr')
  await expect(rows.filter({ hasText: 'Your plan' })).toHaveCount(1, { timeout: 30_000 })
  const alternatives = rows.filter({ hasNotText: 'Your plan' })
  expect(await alternatives.count()).toBeGreaterThanOrEqual(3)
  for (const row of await rows.all()) await expect(row.locator('td').nth(1)).toHaveText(MONEY)
  await expect(page.locator('.lab-verdict')).toHaveText(/Your plan was not the best of these|None of the \d+ alternatives did better/)

  // Each line is named at its end; hiding a rule removes its line and its label, showing it brings both back.
  const chart = page.locator('.lab-chart')
  await expect(chart.locator('.lab-line.current')).toHaveCount(1)
  const other = alternatives.first()
  const name = (await other.getAttribute('data-rule'))!
  await expect(chart.locator(`.lab-line[data-series="${name}"]`)).toHaveCount(1)
  await expect(chart.locator(`.lab-end[data-label="${name}"]`)).toContainText(name)
  await other.getByRole('checkbox').uncheck()
  await expect(chart.locator(`.lab-line[data-series="${name}"]`)).toHaveCount(0)
  await expect(chart.locator(`.lab-end[data-label="${name}"]`)).toHaveCount(0)
  await other.getByRole('checkbox').check()
  await expect(chart.locator(`.lab-line[data-series="${name}"]`)).toHaveClass(/pencil/)

  // Picking a rule takes its line from pencil to a solid colour of its own.
  await other.getByRole('button', { name: `Highlight ${name}` }).click()
  await expect(chart.locator(`.lab-line[data-series="${name}"]`)).toHaveClass(/ink/)

  // Scrubbing with the keyboard reads every visible line at one earlier moment.
  const readout = page.locator('.lab-readout')
  await expect(readout).toContainText('Where each line ended')
  const scrub = page.getByRole('slider', { name: 'Moment in the replay' })
  const end = Number(await scrub.getAttribute('aria-valuenow'))
  await scrub.focus()
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
  expect(Number(await scrub.getAttribute('aria-valuenow'))).toBeLessThan(end)
  await expect(readout).toContainText(/At \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/)
  await expect(readout.locator('.lab-values li')).toHaveCount(await rows.count())
  await expect(scrub).toHaveAttribute('aria-valuetext', /Your plan \$\d/)

  // Stress: the position moves with the keyboard and the sentence follows it, between two of the server's steps.
  const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const outcome = page.locator('.lab-say .lab-outcome')
  const size = page.getByRole('slider', { name: 'Size of the price move, in percent' })
  await expect(outcome).toHaveText(`you would be down about $${money(amount * 0.2)} before any exit.`, { timeout: 30_000 })
  await expect(page.getByLabel('Direction of the price move')).toHaveValue('falls')
  await expect(size).toHaveText('20%')
  await expect(page.getByText('Hypothetical full allocation before exits and fees')).toBeVisible()
  const marker = page.getByRole('slider', { name: 'Price move on the scale' })
  await marker.focus()
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
  await expect(marker).toHaveAttribute('aria-valuenow', '-25')
  await expect(size).toHaveText('25%')
  await expect(outcome).toHaveText(`you would be down about $${money(amount * 0.25)} before any exit.`)
  await expect(page.locator('.lab-stress')).toContainText('between two of the steps below, \u221230% and \u221220%')

  // Three perspectives, labelled as illustrations and not as anyone's words.
  const views = page.locator('.lab-view')
  await expect(views).toHaveCount(3, { timeout: 30_000 })
  await expect(page.getByText('Illustrative research perspectives')).toBeVisible()
  await expect(page.getByText('They are not statements by these people, and they are not advice.')).toBeVisible()
  for (const view of await views.all()) {
    await expect(view.getByRole('heading')).not.toBeEmpty()
    await expect(view.locator('.lab-question')).not.toBeEmpty()
    await expect(view).toContainText('Suggested change:')
  }

  // The two blocks built from the figures above.
  await expect(page.getByRole('heading', { name: 'Change my mind' })).toBeVisible()
  await expect(page.locator('.lab-block').first().locator('.lab-points li').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Make it better' })).toBeVisible()
  await expect(page.getByText('\u201CBetter\u201D here means \u201Cdid better in this replay\u201D, nothing more.')).toBeVisible()

  // "Show me why not" asks nothing of the server: it opens the plan's own numbers.
  const stop = views.filter({ hasText: 'Add a 3% stop' })
  await expect(stop).toHaveCount(1)
  const why = stop.getByRole('button', { name: 'Show me why not' })
  await expect(why).toHaveAttribute('aria-expanded', 'false')
  await why.click()
  await expect(why).toHaveAttribute('aria-expanded', 'true')
  await expect(stop.locator('.lab-why')).toContainText('It has no stop')

  // "Try this change" saves the patch as the next version and returns to the strategy.
  await stop.getByRole('button', { name: 'Try this change' }).click()
  await expect(page).toHaveURL(new RegExp(`/strategy/${id}$`))
  const after = await apiFromPage<Bundle>(page, 'GET', `/api/strategies/${id}`)
  expect(after.strategy.version).toBe(2)
  expect(after.strategy.plan.stop_pct).toBe(3)
  expect(after.strategy.plan.amount).toBe(strategy.plan.amount)

  // The lab survives a reload on its own address and now speaks about version 2, stop included.
  await page.goto(`/strategy/${id}/lab`)
  await page.reload()
  await expect(page.locator('.lab-status')).toContainText('Version 2')
  await expect(page.locator('.lab-stress')).toContainText('Your plan has a 3% stop', { timeout: 30_000 })
  await expect(page.locator('.lab-view').filter({ hasText: 'Your plan already does what this perspective would ask for' })).toHaveCount(1, { timeout: 30_000 })
})

test('a running strategy can be challenged but not changed from here', async ({ page }) => {
  await signUp(page)
  // Simulation needs nothing from the testnet, so the strategy can be started in any environment.
  const strategy = await draft(page, (q) => (q.options.includes('Simulation') ? 'Simulation' : q.options[0]!))
  const id = strategy.strategy_id
  const started = await apiFromPage<Draft>(page, 'POST', `/api/strategies/${id}/activate`, {
    request_id: rid(), strategy_id: id, version: strategy.version, confirmed_version: strategy.version, idempotency_key: `e2e-${rid()}`,
  })
  expect(started.status).toBe('ACTIVE')

  await page.goto(`/strategy/${id}/lab`)
  await expect(page.locator('.lab-view')).toHaveCount(3, { timeout: 30_000 })
  await expect(page.getByRole('region', { name: 'Results of each rule' }).locator('tbody tr').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('This strategy is running').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Try this change' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Show me why not' })).toHaveCount(3)
  await expect(page.locator('.lab-ideas li').first()).toBeVisible({ timeout: 30_000 })
})

test('a strategy that does not exist says so and offers a way out', async ({ page }) => {
  await signUp(page)
  await page.goto('/strategy/not-a-real-strategy/lab')
  await expect(page.getByRole('alert')).toContainText('This strategy could not be found')
  await expect(page.getByRole('link', { name: 'Go to your strategies' })).toBeVisible()
})
