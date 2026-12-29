import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'

const ETH = 'If ETH drops 3% today, buy $100 of it.'
const BIOTECH = 'Biotech is going to be massive.'
const CHINESE = '如果 ETH 今天跌 3%，就买入 100 美元'

interface Saved { strategy_id: string; idea_id?: string }
interface Detail { idea_id: string; strategies: Saved[] }
interface Asked { idea_id: string; question: { field: string; options: string[] } | null }

const line = (page: Page) => page.getByLabel('Your idea, in your own words')
const question = (page: Page) => page.locator('.ideas-ask')
const proposals = (page: Page) => page.locator('.ideas-proposal')
const understood = (page: Page) => page.getByRole('region', { name: 'What was understood' })
/** The parts of the sentence that are marked as understood, left to right. */
const marked = (page: Page) => page.locator('h1 [data-part]')
const ids = (list: Saved[]) => list.map((s) => s.strategy_id).sort()

async function write(page: Page, text: string) {
  await page.goto('/home')
  await line(page).fill(text)
  await line(page).press('Enter')
  await expect(page).toHaveURL(/\/idea\/[0-9a-f]+$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(text)
  return page.url().split('/').pop()!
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

/** Work done while the app is closed: the page leaves the app and strategies are written straight through the API. */
async function workWhileAway(page: Page, tag: string) {
  await page.goto('/api/health')
  const idea = await apiFromPage<Asked>(page, 'POST', '/api/ideas', { text: ETH, request_id: `e2e-${tag}-idea` })
  let asked = idea.question
  for (let i = 0; asked && i < 8; i++) {
    const answer = asked.options.includes('Simulation') ? 'Simulation' : asked.options[0]!
    asked = (await apiFromPage<Asked>(page, 'POST', `/api/ideas/${idea.idea_id}/answers`, { request_id: `e2e-${tag}-${i}`, field: asked.field, answer })).question
  }
  const written = await apiFromPage<{ strategies: Saved[] }>(page, 'POST', `/api/ideas/${idea.idea_id}/strategies`, { request_id: `e2e-${tag}-strategies` })
  expect(written.strategies.length).toBeGreaterThan(0)
  return written.strategies
}

test('an instruction is read, clarified, proposed once and opened as a strategy', async ({ page }) => {
  await signUp(page)
  const id = await write(page, ETH)
  const url = page.url()

  // The parts that were understood are marked in the reader's own sentence, and listed for a screen reader.
  await expect(marked(page)).toHaveText(['ETH', '3%', 'today', 'buy', '$100'])
  await expect(understood(page)).toContainText('an instruction with a condition')
  for (const value of ['ETH', 'Buy', '$100', '3%', 'Today only']) await expect(understood(page)).toContainText(value)
  await expect(understood(page).locator('.ideas-blank', { hasText: 'asked below' })).toBeVisible()
  // The arrival plays once and settles.
  await expect(page.locator('main')).not.toHaveAttribute('data-arrival', '')

  // While something is open, the provisional rule is replayed and labelled as a replay.
  const shape = page.getByRole('region', { name: 'Taking shape' })
  await expect(shape).toContainText(/met on \d+ of the last 30 days/, { timeout: 30_000 })
  await expect(shape).toContainText('Replay, not a trade')

  // A reload half-way restores the same question, settled, without replaying the arrival.
  await expect(question(page).getByRole('heading')).toHaveText('Measure the drop from which price?')
  await question(page).getByRole('button', { name: 'UTC open' }).click()
  await expect(question(page).getByRole('heading')).toHaveText('Where should it run?')
  await page.reload()
  await expect(page).toHaveURL(url)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(ETH)
  expect(await page.locator('main').getAttribute('data-arrival')).toBeNull()
  await expect(question(page).getByRole('heading')).toHaveText('Where should it run?')
  await expect(understood(page).getByRole('button', { name: /Measured from: UTC open/ })).toBeVisible()
  // Where it can run is explained, with what cannot be changed later.
  await expect(question(page)).toContainText('cannot be switched')

  await answerAll(page)
  await expect(page.getByRole('region', { name: 'What we checked' })).toContainText('Listed on Hyperliquid')
  await expect(proposals(page).first()).toBeVisible({ timeout: 30_000 })
  await expect(proposals(page).first()).toContainText('Buy $100 of ETH if it drops 3%')
  await expect(proposals(page).first()).toContainText('Direct.')
  await expect(proposals(page).first().locator('.ideas-figures')).toContainText('Replay, not a trade')
  await expect(proposals(page).first().locator('.ideas-figures')).toContainText('Condition met', { timeout: 30_000 })
  const count = await proposals(page).count()

  // A reload asks with the same request id, so it shows the strategies already written.
  await page.reload()
  await expect(proposals(page).first()).toBeVisible({ timeout: 30_000 })
  await expect(proposals(page)).toHaveCount(count)
  const detail = await apiFromPage<Detail>(page, 'GET', `/api/ideas/${id}`)
  expect(detail.strategies).toHaveLength(count)

  await proposals(page).first().getByRole('link', { name: 'Open this strategy' }).click()
  await expect(page).toHaveURL(/\/strategy\/[0-9a-f]+$/)
  expect(ids(detail.strategies)).toContain(page.url().split('/').pop())
})

test('proposals asked twice give the same strategies', async ({ page }) => {
  await signUp(page)
  const id = await write(page, ETH)
  const path = `/api/ideas/${id}/strategies`
  const requestIds: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith(path)) requestIds.push((r.postDataJSON() as { request_id: string }).request_id) })

  await answerAll(page)
  await expect(proposals(page).first()).toBeVisible({ timeout: 30_000 })
  const first = await apiFromPage<Detail>(page, 'GET', `/api/ideas/${id}`)
  expect(first.strategies.length).toBeGreaterThan(0)

  // The page asks again after a reload, with the same request id, and gets the same strategies back.
  const again = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(path))
  await page.reload()
  const response = await again
  expect(response.status()).toBe(200)
  expect(ids(((await response.json()) as { strategies: Saved[] }).strategies)).toEqual(ids(first.strategies))
  expect(requestIds.length).toBeGreaterThanOrEqual(2)
  expect(new Set(requestIds).size).toBe(1)

  // So does a second request straight after it, as a double click would send.
  const direct = await apiFromPage<{ strategies: Saved[] }>(page, 'POST', path, { request_id: requestIds[0] })
  expect(ids(direct.strategies)).toEqual(ids(first.strategies))
  const after = await apiFromPage<Detail>(page, 'GET', `/api/ideas/${id}`)
  expect(ids(after.strategies)).toEqual(ids(first.strategies))
  await expect(proposals(page)).toHaveCount(first.strategies.length)
})

test('a refused answer shows the server\u2019s message and keeps the answer for correction', async ({ page }) => {
  await signUp(page)
  await write(page, ETH)
  await expect(question(page).getByRole('heading')).toHaveText('Measure the drop from which price?')

  const other = question(page).getByLabel('Something else')
  await other.fill('yesterday\u2019s close')
  const sent = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/answers'))
  await question(page).getByRole('button', { name: 'Answer', exact: true }).click()
  const response = await sent
  expect(response.status()).toBe(422)
  const detail = ((await response.json()) as { detail: string }).detail
  expect(typeof detail).toBe('string')

  await expect(question(page).getByRole('alert')).toContainText(detail.replace(/\.$/, ''))
  await expect(other).toHaveValue('yesterday\u2019s close')
  await expect(question(page).getByRole('heading')).toHaveText('Measure the drop from which price?')

  await other.fill('UTC open')
  await question(page).getByRole('button', { name: 'Answer', exact: true }).click()
  await expect(question(page).getByRole('heading')).toHaveText('Where should it run?')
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
  // A sector view names no asset, amount or direction: nothing is marked in it and all three stay open, in pencil.
  await expect(marked(page)).toHaveCount(0)
  await expect(understood(page).locator('.ideas-blank', { hasText: 'not said' })).toHaveCount(3)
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
  // The same parts are found in Chinese wording.
  await expect(marked(page)).toHaveText(['ETH', '今天', '3%', '买入', '100 美元'])
  for (const value of ['ETH', '$100', '3%']) await expect(understood(page)).toContainText(value)
})

test('an earlier answer can be changed without losing the later ones', async ({ page }) => {
  await signUp(page)
  await write(page, ETH)
  await question(page).getByRole('button', { name: 'UTC open' }).click()
  await expect(question(page).getByRole('heading')).toHaveText('Where should it run?')
  await question(page).getByRole('button', { name: 'Simulation' }).click()
  await expect(question(page).getByRole('heading')).toHaveText('When should we exit?')

  await understood(page).getByRole('button', { name: /Measured from: UTC open/ }).click()
  await expect(question(page).getByRole('heading')).toHaveText('Measure the drop from which price?')
  await question(page).getByRole('button', { name: /Instruction price/ }).click()
  await expect(understood(page).getByRole('button', { name: /Measured from: Instruction price/ })).toBeVisible()
  await expect(understood(page).getByRole('button', { name: /Runs on: Simulation/ })).toBeVisible()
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
  const written = await workWhileAway(page, 'away')

  await page.goto('/home')
  await expect(page.getByRole('heading', { name: `Welcome back, ${user.username}.` })).toBeVisible()
  await expect(page.getByText('Here\u2019s what happened while you were away')).toBeVisible()
  const event = page.locator('.ideas-events li').first()
  await expect(event).toContainText('A draft strategy was written')
  await expect(event).toContainText('UTC')
  await expect(event.getByRole('link')).toHaveAttribute('href', `/strategy/${written[0]!.strategy_id}`)
  const next = page.getByRole('navigation', { name: 'What to do next' })
  await expect(next.getByRole('link', { name: 'See what happened' })).toHaveAttribute('href', '/activity')
  await expect(next.getByRole('link', { name: 'Check my portfolio' })).toHaveAttribute('href', '/portfolio')
  await expect(page.getByRole('region', { name: 'Your strategies' }).getByRole('link').first()).toContainText('Buy $100 of ETH')

  await next.getByRole('button', { name: 'Start something new' }).click()
  await expect(line(page)).toBeFocused()
})

test('the welcome-back summary survives one reload and is gone after it was acknowledged', async ({ page }) => {
  const user = await signUp(page)
  await workWhileAway(page, 'seen')
  const back = page.getByRole('heading', { name: `Welcome back, ${user.username}.` })

  // First arrival: the summary is shown, but the acknowledgement never reaches the server.
  await page.route('**/api/me/visit', (route) => route.abort())
  const tried = page.waitForRequest('**/api/me/visit')
  await page.goto('/home')
  await expect(back).toBeVisible()
  await tried

  // So the server still holds the events, and a reload shows them again.
  const triedAgain = page.waitForRequest('**/api/me/visit')
  await page.reload()
  await expect(back).toBeVisible()
  await expect(page.locator('.ideas-events li').first()).toContainText('A draft strategy was written')
  await triedAgain

  // This time the server can be told: the reader uses the summary, which certainly means it was seen.
  const told = page.waitForResponse((r) => r.url().endsWith('/api/me/visit') && r.status() === 200)
  await page.unroute('**/api/me/visit')
  await page.getByRole('navigation', { name: 'What to do next' }).getByRole('button', { name: 'Start something new' }).click()
  await told

  await page.reload()
  await expect(page.getByRole('heading', { name: new RegExp(`Hey, ${user.username}`) })).toBeVisible()
  await expect(back).toHaveCount(0)
  await expect(page.locator('.ideas-events')).toHaveCount(0)
})

test('reduced motion shows the settled idea page', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUp(page)
  await write(page, ETH)

  // No arrival is played: the page is in its finished state from the first frame.
  expect(await page.locator('main').getAttribute('data-arrival')).toBeNull()
  await expect(marked(page)).toHaveText(['ETH', '3%', 'today', 'buy', '$100'])
  await expect(question(page).getByRole('heading')).toHaveText('Measure the drop from which price?')
  const state = await page.evaluate(() => {
    const main = document.querySelector('main')!
    return {
      moving: document.getAnimations().filter((a) => {
        const target = (a.effect as KeyframeEffect | null)?.target
        return target ? main.contains(target) : false
      }).length,
      strokes: [...main.querySelectorAll('.ideas-stroke path')].map((p) => getComputedStyle(p).strokeDasharray),
      question: getComputedStyle(main.querySelector('.ideas-ask')!).opacity,
    }
  })
  expect(state.moving).toBe(0)
  expect(state.strokes).toHaveLength(5)
  expect(state.strokes.every((dash) => dash === 'none')).toBe(true)
  expect(state.question).toBe('1')
  await expect(page.getByRole('region', { name: 'Taking shape' })).toContainText(/met on \d+ of the last 30 days/, { timeout: 30_000 })
})

test('an idea from another account is not shown', async ({ page }) => {
  await signUp(page)
  await page.goto('/idea/00000000000000000000000000000000')
  await expect(page.getByRole('heading', { name: 'This idea is not in your account.' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to home' }).click()
  await expect(page).toHaveURL(/\/home/)
})
