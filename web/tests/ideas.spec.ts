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

// The idea page is tested first as it is without the route and the person, whatever the build starts with.
// The route tests further down switch them on themselves; the later setting is the one that holds.
test.beforeEach(async ({ page }) => { await preview(page, { journeyPaths: false, figures: false }) })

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
  const sent: { request_id: string; expected_revision?: number }[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith(path)) sent.push(r.postDataJSON() as { request_id: string }) })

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
  expect(sent.length).toBeGreaterThanOrEqual(2)
  expect(new Set(sent.map((body) => body.request_id)).size).toBe(1)
  // The request is tied to the revision of the idea it was made for, and a repeat says the same.
  expect(typeof sent[0]!.expected_revision).toBe('number')
  expect(new Set(sent.map((body) => body.expected_revision)).size).toBe(1)

  // So does a second request straight after it, as a double click would send: the same body again.
  const direct = await apiFromPage<{ strategies: Saved[] }>(page, 'POST', path, sent[0])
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

// ── The questions as a route (preview) ──────────────────────────────────────

const PANIC = 'I want to buy ETH when everyone panics.'
/** The sample's questions on the route, in order: the name of the node and the answer clicked. */
const WALK = [['Approach', 'Oversold'], ['Amount', '$20'], ['Runs on', 'Simulation'], ['Exit', 'After 5 minutes']] as const

interface Step { field: string; answer: string; valid: boolean }
interface Routed { idea_revision: number; question: { field: string } | null; steps: Step[] }
interface Marks { replies: number[]; shown: { at: number; ready: boolean; heading: string; end: boolean }[] }

/** Turns the preview switches on or off for every page of the test, before the app starts. */
const preview = (page: Page, flags: { journeyPaths: boolean; figures: boolean }) =>
  page.addInitScript((value) => { localStorage.setItem('inkling.preview', JSON.stringify(value)) }, flags)
const stage = (page: Page) => page.locator('.journey')
const choice = (page: Page, name: string) => stage(page).locator('.journey-choices').getByRole('button', { name, exact: true })
const nodes = (page: Page) => stage(page).locator('button.journey-node')
const node = (page: Page, label: string) => stage(page).getByRole('button', { name: new RegExp(`^${label}: `) })
const asked = (page: Page) => stage(page).locator('.journey-asked h2')
const answered = (page: Page) => page.waitForResponse((r) => /\/api\/ideas\/[^/]+\/answers$/.test(r.url()) && r.request().method() === 'POST')

/** Clicks one answer on the route and waits for the server to take it. */
async function pick(page: Page, label: string, answer: string) {
  const reply = answered(page)
  await choice(page, answer).click()
  expect((await reply).status()).toBe(200)
  await expect(node(page, label)).toHaveAccessibleName(`${label}: ${answer}. Change`)
}

async function walk(page: Page) {
  for (const [label, answer] of WALK) await pick(page, label, answer)
  await expect(stage(page)).toContainText('Every question is answered')
  await expect(nodes(page)).toHaveCount(WALK.length)
}

/**
 * Notes, inside the page and on the page's own clock, when each answer's reply had fully arrived
 * and when the stage next changed, so the time from one to the other can be read afterwards.
 */
const watchReplies = (page: Page) => page.addInitScript(() => {
  const marks: Marks = { replies: [], shown: [] }
  ;(window as unknown as { __route: Marks }).__route = marks
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) if (/\/answers$/.test(entry.name)) marks.replies.push(entry.responseEnd)
  }).observe({ type: 'resource', buffered: true })
  let last = ''
  new MutationObserver(() => {
    const route = document.querySelector('.journey')
    if (!route) return
    const heading = route.querySelector('.journey-asked h2')?.textContent ?? ''
    const choices = route.querySelectorAll('.journey-choice:not(:disabled), .journey-other input:not(:disabled)').length
    const end = route.querySelector('.journey-end') !== null
    const key = `${heading}|${choices}|${end}`
    if (key === last) return
    last = key
    marks.shown.push({ at: performance.now(), ready: (heading !== '' && choices > 0) || end, heading, end })
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
})

test('route preview: the sample is walked by clicks, and each next question is usable as soon as its reply is in', async ({ page }) => {
  await preview(page, { journeyPaths: true, figures: true })
  await watchReplies(page)
  await signUp(page)
  const id = await write(page, PANIC)

  // The route replaces the question block; the page around it is the one it was.
  await expect(asked(page)).toBeVisible()
  await expect(question(page)).toHaveCount(0)
  await expect(stage(page).locator('.figure')).toHaveCount(1)
  await expect(nodes(page)).toHaveCount(0)
  await expect(understood(page).locator('.ideas-blank', { hasText: 'asked above' })).toBeVisible()

  await walk(page)
  await expect(nodes(page)).toHaveText(WALK.map(([label, answer]) => `${label}${answer}`))
  await expect(proposals(page).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.getByText('Thinking it through')).toHaveCount(0)

  // The route is the server's: every step it holds is a node, in its order.
  const saved = await apiFromPage<Routed>(page, 'GET', `/api/ideas/${id}`)
  expect(saved.question).toBeNull()
  expect(saved.steps.filter((s) => s.valid).map((s) => s.answer)).toEqual(WALK.map(([, answer]) => answer))

  // From each reply having arrived to the next question (or the end) being there to use.
  const marks = await page.evaluate(() => (window as unknown as { __route: Marks }).__route)
  expect(marks.replies).toHaveLength(WALK.length)
  const waits = marks.replies.map((reply) => {
    // The question that was answered must not come back: what counts is the next one, or the end of the route.
    const before = marks.shown.filter((s) => s.at < reply && s.ready).pop()
    const after = marks.shown.filter((s) => s.at >= reply)
    expect(after.filter((s) => s.heading !== '' && s.heading === before?.heading), 'the answered question was not shown again').toHaveLength(0)
    const next = after.find((s) => s.ready && (s.end || s.heading !== before?.heading))
    expect(next, 'the stage was usable again after the reply').toBeTruthy()
    return Math.round(next!.at - reply)
  })
  test.info().annotations.push({ type: 'reply to usable, ms', description: waits.join(', ') })
  console.log(`route preview: reply to usable, ms: ${waits.join(', ')}`)
  for (const wait of waits) expect(wait).toBeLessThan(300)
})

test('route preview: an earlier answer is reopened in place and changed', async ({ page }) => {
  await preview(page, { journeyPaths: true, figures: true })
  await signUp(page)
  const id = await write(page, PANIC)
  await pick(page, 'Approach', 'Oversold')
  const amountAsked = (await asked(page).textContent()) ?? ''
  await pick(page, 'Amount', '$20')
  const openAsked = (await asked(page).textContent()) ?? ''
  expect(openAsked).not.toBe(amountAsked)

  // The node opens its own question again, with the answer given marked and the others on offer.
  await node(page, 'Amount').click()
  await expect(asked(page)).toHaveText(amountAsked)
  await expect(node(page, 'Amount')).toHaveAttribute('aria-expanded', 'true')
  await expect(choice(page, '$20')).toHaveAttribute('aria-pressed', 'true')
  await expect(choice(page, '$50')).toHaveAttribute('aria-pressed', 'false')

  // Escape closes it, and so does a click anywhere else: the open question is back.
  await page.keyboard.press('Escape')
  await expect(asked(page)).toHaveText(openAsked)
  await node(page, 'Amount').click()
  await expect(asked(page)).toHaveText(amountAsked)
  await page.getByRole('heading', { level: 1 }).click()
  await expect(asked(page)).toHaveText(openAsked)

  // Another choice answers that step again through the ordinary call, tied to the revision on screen.
  await node(page, 'Amount').click()
  const reply = answered(page)
  await choice(page, '$50').click()
  const response = await reply
  expect(response.status()).toBe(200)
  expect(response.request().postDataJSON()).toMatchObject({ field: 'amount', answer: '$50', expected_revision: 2 })
  await expect(node(page, 'Amount')).toHaveAccessibleName('Amount: $50. Change')
  await expect(understood(page)).toContainText('$50')

  // What stays on the route afterwards is what the server still holds, no more, and the changed node kept its place.
  const saved = await apiFromPage<Routed>(page, 'GET', `/api/ideas/${id}`)
  const held = saved.steps.filter((s) => s.valid && s.field !== saved.question?.field)
  await expect(nodes(page)).toHaveCount(held.length)
  expect(held.map((s) => s.answer)).toContain('$50')
  expect(held.map((s) => s.answer)).not.toContain('$20')
  await expect(nodes(page).first()).toHaveText('ApproachOversold')
  await expect(nodes(page).nth(1)).toHaveText('Amount$50')

  // Opened once more it still asks its own question, now with the new answer marked.
  await node(page, 'Amount').click()
  await expect(asked(page)).toHaveText(amountAsked)
  await expect(choice(page, '$50')).toHaveAttribute('aria-pressed', 'true')
  await expect(choice(page, '$20')).toHaveAttribute('aria-pressed', 'false')
})

test('route preview without the person: nothing is drawn of them and the route still completes', async ({ page }) => {
  await preview(page, { journeyPaths: true, figures: false })
  await signUp(page)
  await write(page, PANIC)
  await expect(asked(page)).toBeVisible()
  await expect(page.locator('.figure')).toHaveCount(0)
  await walk(page)
  await expect(page.locator('.figure')).toHaveCount(0)
  await expect(proposals(page).first()).toBeVisible({ timeout: 60_000 })
})

test('route preview with reduced motion: every change is simply there', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await preview(page, { journeyPaths: true, figures: true })
  await signUp(page)
  await write(page, PANIC)
  await expect(asked(page)).toBeVisible()
  await expect(page.locator('main')).not.toHaveAttribute('data-arrival', '')
  // One strand for each choice and one for typing, already drawn; the person stands at the frontier.
  await expect(stage(page).locator('.journey-strand')).toHaveCount(await stage(page).locator('.journey-choice, .journey-other').count())
  await expect(stage(page).locator('.figure')).toHaveCount(1)

  const reply = answered(page)
  await choice(page, 'Oversold').click()
  // Nothing is in motion, so there is nothing to skip.
  await expect(page.getByRole('button', { name: 'Skip animation' })).toHaveCount(0)
  expect((await reply).status()).toBe(200)
  await expect(node(page, 'Approach')).toHaveAccessibleName('Approach: Oversold. Change')
  await expect(page.getByRole('button', { name: 'Skip animation' })).toHaveCount(0)

  for (const [label, answer] of WALK.slice(1)) await pick(page, label, answer)
  await expect(stage(page)).toContainText('Every question is answered')
  await expect(nodes(page)).toHaveCount(WALK.length)
})

test('route preview: a slow reply says it is thinking, shows no question of its own, and can be sent again unchanged', async ({ page }) => {
  await preview(page, { journeyPaths: true, figures: true })
  await signUp(page)
  await write(page, PANIC)
  const first = (await asked(page).textContent()) ?? ''

  // The first send is held back for longer than the page is willing to wait in silence.
  const bodies: string[] = []
  let held = false
  await page.route('**/api/ideas/*/answers', async (route) => {
    bodies.push(route.request().postData() ?? '')
    if (!held) { held = true; await new Promise((done) => setTimeout(done, 12_000)) }
    await route.continue().catch(() => undefined)
  })

  await choice(page, 'Oversold').click()
  await expect(stage(page).getByText('Thinking it through')).toBeVisible()
  // While it waits there is no question and nothing to choose: the next one is never guessed.
  await expect(asked(page)).toHaveCount(0)
  await expect(stage(page).locator('.journey-choice')).toHaveCount(0)
  await expect(page.getByText(first)).toHaveCount(0)
  await expect(stage(page)).toHaveAttribute('aria-busy', 'true')

  // After a long wait the same request can be sent again: same id, same body.
  const again = stage(page).getByRole('button', { name: 'Try again' })
  await expect(again).toBeVisible({ timeout: 15_000 })
  await again.click()
  await expect(node(page, 'Approach')).toHaveAccessibleName('Approach: Oversold. Change')
  await expect(stage(page).getByText('Thinking it through')).toHaveCount(0)
  await expect(asked(page)).toBeVisible()
  await expect(asked(page)).not.toHaveText(first)
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toBe(bodies[0])
  expect(JSON.parse(bodies[0]!)).toMatchObject({ field: 'focus', answer: 'Oversold', expected_revision: 0 })

  // The held reply arrives later and changes nothing.
  const next = (await asked(page).textContent()) ?? ''
  await page.waitForResponse((r) => /\/answers$/.test(r.url()), { timeout: 20_000 }).catch(() => undefined)
  await expect(asked(page)).toHaveText(next)
  await expect(nodes(page)).toHaveCount(1)
})

test('route preview: when the idea changed elsewhere it is read again and what was typed stays', async ({ page }) => {
  await preview(page, { journeyPaths: true, figures: true })
  await signUp(page)
  const id = await write(page, PANIC)
  const first = (await asked(page).textContent()) ?? ''

  // The server says once that the idea has moved on since this page read it.
  let refused = 0
  await page.route('**/api/ideas/*/answers', async (route) => {
    if (refused++ === 0) await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'Idea revision changed. Reload the idea.' }) })
    else await route.continue()
  })
  const reread = page.waitForResponse((r) => r.url().endsWith(`/api/ideas/${id}`) && r.request().method() === 'GET')

  const typing = stage(page).getByLabel('Something else')
  await typing.fill('when funding turns negative')
  await typing.press('Enter')
  expect((await reread).status()).toBe(200)

  // The page shows where the idea stands, says what happened, and the words are still in the box.
  await expect(stage(page).getByRole('status')).toContainText('changed somewhere else')
  await expect(asked(page)).toHaveText(first)
  await expect(typing).toHaveValue('when funding turns negative')
  await expect(nodes(page)).toHaveCount(0)

  // The question is still usable.
  await pick(page, 'Approach', 'Oversold')
  await expect(stage(page).getByText('changed somewhere else')).toHaveCount(0)
})

test('route preview: a refused answer shows the server\u2019s words, keeps what was typed and leaves the question open', async ({ page }) => {
  await preview(page, { journeyPaths: true, figures: true })
  await signUp(page)
  await write(page, PANIC)
  const first = (await asked(page).textContent()) ?? ''

  // The server refuses one answer, in its own words.
  let refused = 0
  await page.route('**/api/ideas/*/answers', async (route) => {
    if (refused++ === 0) await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ detail: 'Choose a signal that can be measured' }) })
    else await route.continue()
  })
  const typing = stage(page).getByLabel('Something else')
  await typing.fill('when it feels cheap')
  await typing.press('Enter')

  await expect(stage(page).getByRole('alert')).toContainText('Choose a signal that can be measured')
  await expect(asked(page)).toHaveText(first)
  await expect(typing).toHaveValue('when it feels cheap')
  await expect(typing).toHaveAttribute('aria-invalid', 'true')
  await expect(nodes(page)).toHaveCount(0)
  // The choices are back and still work.
  await pick(page, 'Approach', 'Oversold')
  await expect(stage(page).getByRole('alert')).toHaveCount(0)
})

test('route preview: the keyboard meets the question, its choices, typing, then the earlier steps', async ({ page }) => {
  await preview(page, { journeyPaths: true, figures: true })
  await signUp(page)
  await write(page, PANIC)
  await expect(asked(page)).toBeVisible()

  // A choice made with the keyboard takes the keyboard on to the next question.
  await choice(page, 'Oversold').focus()
  const reply = answered(page)
  await page.keyboard.press('Enter')
  expect((await reply).status()).toBe(200)
  await expect(node(page, 'Approach')).toHaveAccessibleName('Approach: Oversold. Change')
  await expect(asked(page)).toBeFocused()

  const met: string[] = []
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab')
    met.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? ''))
  }
  expect(met).toEqual(['$20', '$50', '$100', 'Something else', 'Approach: Oversold. Change'])

  // Opening the earlier step from the keyboard goes to its question; Escape comes back to the step.
  await page.keyboard.press('Enter')
  await expect(node(page, 'Approach')).toHaveAttribute('aria-expanded', 'true')
  await expect(asked(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(node(page, 'Approach')).toHaveAttribute('aria-expanded', 'false')
  await expect(node(page, 'Approach')).toBeFocused()
})
