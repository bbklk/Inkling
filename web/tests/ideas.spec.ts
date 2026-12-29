import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'

const ETH = 'If ETH drops 3% today, buy $100 of it.'
const BIOTECH = 'Biotech is going to be massive.'
const CHINESE = '如果 ETH 今天跌 3%，就买入 100 美元'

interface HomeShape { ideas: { idea_id: string }[]; strategies: { strategy_id: string; original_idea: string }[] }

const line = (page: Page) => page.getByLabel('Your idea, in your own words')
const question = (page: Page) => page.locator('.ideas-ask')
const proposals = (page: Page) => page.locator('.ideas-proposal')

async function write(page: Page, text: string) {
  await page.goto('/home')
  await line(page).fill(text)
  await line(page).press('Enter')
  await expect(page).toHaveURL(/\/idea\/[0-9a-f]+$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(text)
}

/** Answers every question in turn. Simulation is preferred so the run does not depend on the testnet being ready. */
async function answerAll(page: Page) {
  for (let i = 0; i < 8; i++) {
    await expect(question(page).or(page.getByRole('heading', { name: 'What we checked' })).first()).toBeVisible()
    if (!(await question(page).count())) return
    const asked = (await question(page).getByRole('heading').textContent()) ?? ''
    const options = question(page).locator('.option')
    const simulation = options.filter({ hasText: 'Simulation' })
    await ((await simulation.count()) ? simulation.first() : options.first()).click()
    await expect(page.getByRole('heading', { name: asked, exact: true })).toHaveCount(0)
  }
  throw new Error('The questions did not end')
}

test('an instruction is read, clarified, proposed once and opened as a strategy', async ({ page }) => {
  await signUp(page)
  await write(page, ETH)
  const url = page.url()

  // What was understood is shown before anything is asked.
  const read = page.getByRole('region', { name: 'What was understood' })
  await expect(read).toContainText('an instruction with a condition')
  for (const value of ['ETH', 'Buy', '$100', '3%', 'Today only']) await expect(read.locator('.ideas-ink', { hasText: value }).first()).toBeVisible()
  await expect(read.locator('.tok.pending', { hasText: 'asked below' })).toBeVisible()

  // A reload half-way restores the same question.
  await expect(question(page).getByRole('heading')).toHaveText('Measure the drop from which price?')
  await question(page).getByRole('button', { name: 'UTC open' }).click()
  await expect(question(page).getByRole('heading')).toHaveText('Where should it run?')
  await page.reload()
  await expect(page).toHaveURL(url)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(ETH)
  await expect(question(page).getByRole('heading')).toHaveText('Where should it run?')
  await expect(page.getByRole('region', { name: 'Your answers' })).toContainText('Measured from: UTC open')

  await answerAll(page)
  await expect(page.getByRole('region', { name: 'What we checked' })).toContainText('Listed on Hyperliquid')
  await expect(proposals(page).first()).toBeVisible({ timeout: 30_000 })
  await expect(proposals(page).first()).toContainText('Buy $100 of ETH if it drops 3%')
  await expect(proposals(page).first()).toContainText('Direct.')
  const count = await proposals(page).count()

  // Asking for strategies again would duplicate them, so a reload shows the ones already written.
  await page.reload()
  await expect(proposals(page).first()).toBeVisible({ timeout: 30_000 })
  await expect(proposals(page)).toHaveCount(count)
  const home = await apiFromPage<HomeShape>(page, 'GET', '/api/me/home')
  expect(home.strategies.filter((s) => s.original_idea === ETH)).toHaveLength(count)

  await proposals(page).first().getByRole('link', { name: 'Open this strategy' }).click()
  await expect(page).toHaveURL(new RegExp(`/strategy/${home.strategies[0]!.strategy_id}$`))
})

test('unfinished ideas wait on the home page and reopen at their question', async ({ page }) => {
  await signUp(page)
  await write(page, ETH)
  await write(page, BIOTECH)
  await expect(question(page).getByRole('heading')).toHaveText('How would you like exposure?')

  await page.goto('/home')
  const waiting = page.getByRole('region', { name: 'Pick up where you left off' })
  await expect(waiting.getByRole('link')).toHaveCount(2)
  await expect(waiting).toContainText(ETH)
  await expect(waiting).toContainText('Waiting for your answer: Measure the drop from which price?')
  await expect(page.getByRole('region', { name: 'Your strategies' })).toContainText('No strategies yet')

  await waiting.getByRole('link', { name: new RegExp(BIOTECH) }).click()
  await expect(page).toHaveURL(/\/idea\//)
  await expect(question(page).getByRole('heading')).toHaveText('How would you like exposure?')
  // A sector view names no asset, amount or direction: all three stay open, in pencil.
  await expect(page.getByRole('region', { name: 'What was understood' }).locator('.tok.pending', { hasText: 'not said' })).toHaveCount(3)
})

test('Chinese input: composing never sends, Shift+Enter breaks the line, Enter sends', async ({ page }) => {
  await signUp(page)
  await page.goto('/home')
  await line(page).fill(CHINESE)

  // Enter while an input method is composing only confirms a candidate.
  await line(page).evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })))
  await page.waitForTimeout(400)
  await expect(page).toHaveURL(/\/home/)

  await line(page).press('Shift+Enter')
  await expect(line(page)).toHaveValue(`${CHINESE}\n`)
  await expect(page).toHaveURL(/\/home/)
  await line(page).fill(CHINESE)
  await line(page).press('Enter')
  await expect(page).toHaveURL(/\/idea\//)
  const read = page.getByRole('region', { name: 'What was understood' })
  for (const value of ['ETH', '$100', '3%']) await expect(read.locator('.ideas-ink', { hasText: value }).first()).toBeVisible()
})

test('an earlier answer can be changed without losing the later ones', async ({ page }) => {
  await signUp(page)
  await write(page, ETH)
  await question(page).getByRole('button', { name: 'UTC open' }).click()
  await expect(question(page).getByRole('heading')).toHaveText('Where should it run?')
  await question(page).getByRole('button', { name: 'Simulation' }).click()
  await expect(question(page).getByRole('heading')).toHaveText('When should we exit?')

  const answers = page.getByRole('region', { name: 'Your answers' })
  await answers.getByRole('button', { name: /Measured from: UTC open/ }).click()
  await expect(question(page).getByRole('heading')).toHaveText('Measure the drop from which price?')
  await question(page).getByRole('button', { name: /Instruction price/ }).click()
  await expect(answers).toContainText('Measured from: Instruction price')
  await expect(answers).toContainText('Runs on: Simulation')
  await expect(question(page).getByRole('heading')).toHaveText('When should we exit?')
})

test('ways in fill the line, and a link can suggest a first idea', async ({ page }) => {
  await signUp(page)
  await page.goto(`/home?idea=${encodeURIComponent(BIOTECH)}`)
  await expect(line(page)).toHaveValue(BIOTECH)

  await page.getByRole('button', { name: 'I want to trade' }).click()
  await expect(line(page)).toHaveValue('Buy $20 of ETH now')
  await expect(line(page)).toBeFocused()
  await page.getByRole('button', { name: 'I\u2019m worried' }).click()
  await expect(line(page)).toHaveValue('I\u2019m nervous about the market this month.')

  // Either a real headline with its source and a link, or an example view in the line. Never invented news.
  await line(page).fill('')
  await page.getByRole('button', { name: 'Inspire me' }).click()
  const spark = page.locator('.ideas-spark')
  await expect(spark).not.toBeEmpty()
  if (await spark.getByRole('link').count()) {
    await expect(spark.getByRole('link')).toHaveAttribute('href', /^https:\/\//)
    await expect(spark).toContainText('UTC')
  } else {
    await expect(line(page)).not.toHaveValue('')
  }
})

test('a returning reader is told what happened and where to continue', async ({ page }) => {
  const user = await signUp(page)
  // Work done while the app is closed: the page leaves the app, and strategies are written straight through the API.
  await page.goto('/api/health')
  const idea = await apiFromPage<{ idea_id: string; question: { field: string; options: string[] } | null }>(page, 'POST', '/api/ideas', { text: ETH, request_id: 'e2e-away-idea' })
  let asked = idea.question
  for (let i = 0; asked && i < 8; i++) {
    const answer = asked.options.includes('Simulation') ? 'Simulation' : asked.options[0]!
    asked = (await apiFromPage<typeof idea>(page, 'POST', `/api/ideas/${idea.idea_id}/answers`, { request_id: `e2e-away-${i}`, field: asked.field, answer })).question
  }
  const written = await apiFromPage<{ strategies: { strategy_id: string }[] }>(page, 'POST', `/api/ideas/${idea.idea_id}/strategies`, { request_id: 'e2e-away-strategies' })
  expect(written.strategies.length).toBeGreaterThan(0)

  await page.goto('/home')
  await expect(page.getByRole('heading', { name: `Welcome back, ${user.username}.` })).toBeVisible()
  await expect(page.getByText('Here\u2019s what happened while you were away')).toBeVisible()
  const event = page.locator('.ideas-events li').first()
  await expect(event).toContainText('A draft strategy was written')
  await expect(event).toContainText('UTC')
  await expect(event.getByRole('link')).toHaveAttribute('href', `/strategy/${written.strategies[0]!.strategy_id}`)
  const next = page.getByRole('navigation', { name: 'What to do next' })
  await expect(next.getByRole('link', { name: 'See what happened' })).toHaveAttribute('href', '/activity')
  await expect(next.getByRole('link', { name: 'Check my portfolio' })).toHaveAttribute('href', '/portfolio')
  await expect(page.getByRole('region', { name: 'Your strategies' }).getByRole('link').first()).toContainText('Buy $100 of ETH')

  await next.getByRole('button', { name: 'Start something new' }).click()
  await expect(line(page)).toBeFocused()
})

test('an idea from another account is not shown', async ({ page }) => {
  await signUp(page)
  await page.goto('/idea/00000000000000000000000000000000')
  await expect(page.getByRole('heading', { name: 'This idea is not in your account.' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to home' }).click()
  await expect(page).toHaveURL(/\/home/)
})
