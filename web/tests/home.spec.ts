import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'

// The home page's first screen: salutation, the one thing to do now, the reader's own line.
// Desktop only: the composition under test is the desktop one.
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The home composition is tested on desktop.')
})

const ETH = 'If ETH drops 3% today, buy $100 of it.'
const BIOTECH = 'Biotech is going to be massive.'
const SIZES = [{ width: 1280, height: 720 }, { width: 1440, height: 900 }] as const

interface Asked { idea_id: string; question: { field: string; options: string[] } | null }
interface Saved { strategy_id: string; version: number }
interface HomeAnswer { since_last_visit: { cursor: number }[]; since_last_visit_cursor?: number }

const writingLine = (page: Page) => page.getByLabel('Your idea, in your own words')
const emblem = (page: Page) => page.getByRole('img', { name: 'Your line, an emblem drawn from your name and answers. It is not price data.' })
const marks = (page: Page) => page.locator('.home-mark')
const today = (page: Page) => page.getByRole('button', { name: 'Today. Write your next idea' })
const tag = () => Math.random().toString(36).slice(2, 8)

/** An idea written through the API, as if on another visit. */
const idea = (page: Page, text: string) => apiFromPage<Asked>(page, 'POST', '/api/ideas', { text, request_id: `home-${tag()}` })

/** Answers every question of an idea and has its strategies written. Simulation, so nothing depends on the testnet. */
async function strategiesFor(page: Page, first: Asked) {
  let asked = first.question
  for (let i = 0; asked && i < 8; i++) {
    const answer = asked.options.includes('Simulation') ? 'Simulation' : asked.options[0]!
    asked = (await apiFromPage<Asked>(page, 'POST', `/api/ideas/${first.idea_id}/answers`, { request_id: `home-${tag()}`, field: asked.field, answer })).question
  }
  const written = await apiFromPage<{ strategies: Saved[] }>(page, 'POST', `/api/ideas/${first.idea_id}/strategies`, { request_id: `home-${tag()}` })
  expect(written.strategies.length).toBeGreaterThan(0)
  return written.strategies
}

/** Tells the server everything so far was seen, so the next visit to the home page is an ordinary one and not a return. */
async function seen(page: Page) {
  const home = await apiFromPage<HomeAnswer>(page, 'GET', '/api/me/home')
  const cursor = home.since_last_visit_cursor ?? home.since_last_visit.reduce((m, e) => Math.max(m, e.cursor), 0)
  if (cursor > 0) await apiFromPage(page, 'POST', '/api/me/visit', { cursor })
}

async function openHome(page: Page, query = '') {
  await page.goto(`/home${query}`)
  await expect(emblem(page)).toBeVisible()
  // The line has drawn itself across to today.
  await expect(page.locator('.home-line')).toHaveAttribute('data-arrived', 'true')
}

const top = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!.y
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** The first screen reads top to bottom in the given order, and all of it is inside the window. */
async function expectFirstScreen(page: Page, order: string[]) {
  const size = page.viewportSize()!
  const tops: number[] = []
  for (const selector of order) tops.push(await top(page, selector))
  expect(tops, `order of ${order.join(', ')}`).toEqual([...tops].sort((a, b) => a - b))
  expect(tops[0]!).toBeGreaterThan(0)
  const line = (await page.locator('.home-line').boundingBox())!
  expect(line.y + line.height, `the line ends inside ${size.width}x${size.height}`).toBeLessThanOrEqual(size.height)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  expect(await page.evaluate(() => scrollY)).toBe(0)
}

test('a new reader sees the salutation, the writing line and their own line with nothing on it yet', async ({ page }) => {
  await page.setViewportSize(SIZES[0])
  const user = await signUp(page)
  await openHome(page, '?figures=off')

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Hey, ${user.username}. What\u2019s your take today?`)
  await expect(writingLine(page)).toBeVisible()
  await expect(page.getByRole('region', { name: /Your current/ })).toHaveCount(0)

  // Their line is there without any profile answer, in pencil, and says what it is.
  await expect(page.locator('.home-line path.line')).toHaveAttribute('data-matter', 'pencil')
  await expect(page.locator('.home-line path.line')).toHaveAttribute('d', /^M[\d. ]+[CL]/)
  await expect(page.locator('.home-line figcaption')).toHaveText('Your line. An emblem drawn from your name and answers, not price data. Your ideas will sit on it, oldest first. The far end is today.')
  await expect(marks(page)).toHaveCount(0)
  await expect(page.locator('.home-key')).toHaveCount(0)
  await expect(page.locator('.figure')).toHaveCount(0)

  await expectFirstScreen(page, ['h1', '#ideas-line', '.ideas-ways', '.home-line-plot', '.home-line figcaption'])

  // The far end is today: it takes the reader to where the next idea is written.
  await today(page).click()
  await expect(writingLine(page)).toBeFocused()
  await expect(page.getByRole('region', { name: 'Your strategies' })).toContainText('No strategies yet')
})

test('an idea in progress is offered first, and its mark on the line leads back to it', async ({ page }) => {
  await page.setViewportSize(SIZES[0])
  const user = await signUp(page)
  await page.goto('/home')
  await writingLine(page).fill(BIOTECH)
  await writingLine(page).press('Enter')
  await expect(page).toHaveURL(/\/idea\/[0-9a-f]+$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(BIOTECH)
  const id = page.url().split('/').pop()!

  await openHome(page)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Hey, ${user.username}. You have an idea open.`)
  const current = page.getByRole('region', { name: 'Your current idea' })
  await expect(current).toContainText(BIOTECH)
  await expect(current).toContainText('Waiting for your answer: How would you like exposure?')
  await expect(current).toContainText(/Written \d{4}-\d\d-\d\d \d\d:\d\d UTC/)
  await expect(current.getByRole('link')).toHaveCount(1)
  await expect(current.getByRole('link', { name: 'Continue this idea' })).toHaveAttribute('href', `/idea/${id}`)

  // A new idea is still one line away on the same screen; it is just not the loudest thing.
  await expect(page.getByRole('heading', { name: 'Or write a new one' })).toBeVisible()
  await expect(writingLine(page)).toBeInViewport({ ratio: 1 })
  await expectFirstScreen(page, ['h1', '.home-current', '#ideas-line', '.ideas-ways', '.home-line-plot', '.home-line figcaption'])
  const sizes = await page.evaluate(() => ({
    words: parseFloat(getComputedStyle(document.querySelector('.home-current-words')!).fontSize),
    line: parseFloat(getComputedStyle(document.querySelector('#ideas-line')!).fontSize),
  }))
  expect(sizes.words).toBeGreaterThan(sizes.line)

  // The same idea is a pencil mark on the line, named in full, and its words hang under it.
  await expect(marks(page)).toHaveCount(1)
  const mark = page.getByRole('link', { name: /^Idea: \u201CBiotech is going to be massive\u201D\. Waiting for your answer\. Written \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/ })
  await expect(mark).toHaveAttribute('data-matter', 'pencil')
  await expect(mark).toHaveAttribute('aria-current', 'true')
  await expect(mark).toHaveAttribute('href', `/idea/${id}`)
  await expect(page.locator('.home-line-words')).toHaveText(`\u201C${BIOTECH}\u201DWaiting for your answer`)
  await expect(page.locator('.home-line figcaption')).toContainText('not price data')
  await expect(page.locator('.home-key')).toHaveText('OpenRunningPaused or finished')
  // The list further down still has it too.
  await expect(page.getByRole('region', { name: 'Pick up where you left off' }).getByRole('link')).toHaveCount(1)

  // Writing a new idea makes that the one thing to do: the way back steps down from cobalt.
  const back = current.getByRole('link', { name: 'Continue this idea' })
  await expect(back).toHaveClass(/\bink\b/)
  await writingLine(page).fill('Gold holds up when rates fall.')
  await expect(back).toHaveClass(/\bline\b/)
  await expect(page.getByRole('button', { name: 'Shape it' })).toBeEnabled()
  await writingLine(page).fill('')
  await expect(back).toHaveClass(/\bink\b/)

  await mark.click()
  await expect(page).toHaveURL(new RegExp(`/idea/${id}$`))
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(BIOTECH)
})

test('a thought not started is pencil and a started strategy is ink, in the order they were written', async ({ page }) => {
  const user = await signUp(page)
  // The work is done with the app closed, a second or more apart so the order of writing is plain.
  await page.goto('/api/health')
  const [started] = await strategiesFor(page, await idea(page, ETH))
  await apiFromPage(page, 'POST', `/api/strategies/${started!.strategy_id}/backtest`, { request_id: `home-${tag()}`, strategy_id: started!.strategy_id, version: started!.version, days: 30 })
  await apiFromPage(page, 'POST', `/api/strategies/${started!.strategy_id}/activate`, {
    request_id: `home-${tag()}`, strategy_id: started!.strategy_id, version: started!.version, confirmed_version: started!.version, idempotency_key: `home-${tag()}`,
  })
  await page.waitForTimeout(1_100)
  const second = await idea(page, 'If BTC drops 2% today, buy $50 of it.')
  const drafts = await strategiesFor(page, second)
  await page.waitForTimeout(1_100)
  const open = await idea(page, BIOTECH)

  // Arriving with all that unseen, the summary of what happened offers the way back, so the idea is not offered twice.
  await openHome(page)
  await expect(page.getByRole('heading', { name: `Welcome back, ${user.username}.` })).toBeVisible()
  await expect(page.getByRole('region', { name: /Your current/ })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'What to do next' }).getByRole('link', { name: 'Continue my idea' })).toHaveAttribute('href', `/idea/${open.idea_id}`)
  await expect(marks(page)).toHaveCount(3)

  await seen(page)
  await openHome(page)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Hey, ${user.username}. You have an idea open.`)
  await expect(marks(page)).toHaveCount(3)
  const list = page.getByRole('list', { name: 'Your ideas and strategies on your line, oldest first' })
  await expect(list.getByRole('link')).toHaveCount(3)
  const [first, middle, third] = [marks(page).nth(0), marks(page).nth(1), marks(page).nth(2)]
  // The started strategy is ink and stands for its idea.
  await expect(first).toHaveAttribute('href', `/strategy/${started!.strategy_id}`)
  await expect(first).toHaveAttribute('data-matter', 'ink')
  await expect(first).toHaveAttribute('aria-label', /^Strategy: Buy \$100 of ETH .+\. Written \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/)
  await expect(first).not.toHaveAttribute('aria-label', /Draft/)
  // A sentence with dollars in it always says where it runs: none of it is real money.
  await expect(first).toHaveAttribute('aria-label', /\. Simulation\. Written /)
  await first.hover()
  await expect(page.locator('.home-line-words')).toContainText('Buy $100 of ETH')
  await expect(page.locator('.home-line-words')).toContainText('\u00b7 Simulation')
  // An idea whose drafts were never started is one pencil mark in the reader's words, however many
  // drafts the server wrote for it: one draft is the way back, several are compared on the idea's page.
  await expect(middle).toHaveAttribute('data-matter', 'pencil')
  if (drafts.length === 1) {
    await expect(middle).toHaveAttribute('href', `/strategy/${drafts[0]!.strategy_id}`)
    await expect(middle).toHaveAttribute('aria-label', /^Idea: \u201CIf BTC drops 2% today, buy \$50 of it\u201D\. Draft, not started\. Written /)
  } else {
    await expect(middle).toHaveAttribute('href', `/idea/${second.idea_id}`)
    await expect(middle).toHaveAttribute('aria-label', new RegExp(`^Idea: \u201CIf BTC drops 2% today, buy \\$50 of it\u201D\\. ${drafts.length} drafts, none started\\. Written `))
  }
  await expect(third).toHaveAttribute('href', `/idea/${open.idea_id}`)
  await expect(third).toHaveAttribute('data-matter', 'pencil')
  await expect(third).toHaveAttribute('aria-current', 'true')
  // Left to right is oldest to newest, and the far end stays free for today.
  const xs = await marks(page).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left))
  expect(xs).toEqual([...xs].sort((a, b) => a - b))
  const end = (await today(page).boundingBox())!
  expect(xs[2]!).toBeLessThan(end.x - 40)

  // A mark under the pointer says what it is, under the line; leaving it gives the words back to the current idea.
  await middle.hover()
  await expect(page.locator('.home-line-words')).toContainText('If BTC drops 2% today, buy $50 of it.')
  await expect(page.locator('.home-line-words')).toContainText(/[Dd]raft/)
  await page.mouse.move(600, 20)
  await expect(page.locator('.home-line-words')).toContainText(BIOTECH)
  // The plot itself carries no words and no numbers: no axis, no price, no return.
  expect(await page.locator('.home-line-plot').innerText()).toMatch(/^\s*$/)
  await expect(page.locator('.home-line-plot svg text')).toHaveCount(0)
})

test('an idea with drafts that were never started is offered as the reader wrote it, with one way back', async ({ page }) => {
  await page.setViewportSize(SIZES[0])
  const user = await signUp(page)
  await page.goto('/home')
  const PANIC = 'I want to buy ETH when everyone panics.'
  const thought = await idea(page, PANIC)
  const drafts = await strategiesFor(page, thought)
  await seen(page)
  await openHome(page)

  const several = drafts.length > 1
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Hey, ${user.username}. You have ${several ? 'drafts' : 'a draft'} open.`)
  const current = page.getByRole('region', { name: several ? 'Your current drafts' : 'Your current draft' })
  await expect(current).toContainText(PANIC)
  await expect(current.getByRole('link')).toHaveCount(1)
  const back = current.getByRole('link', { name: several ? 'Compare the drafts' : 'Open this draft' })
  await expect(back).toHaveAttribute('href', several ? `/idea/${thought.idea_id}` : `/strategy/${drafts[0]!.strategy_id}`)
  await expect(current).toContainText(several ? `${drafts.length} drafts to compare. None is running.` : 'A draft for Simulation, not running:')
  // One mark for the thought, not one for each draft, and it leads where the way back leads.
  await expect(marks(page)).toHaveCount(1)
  await expect(marks(page).first()).toHaveAttribute('href', (await back.getAttribute('href'))!)
  await expect(marks(page).first()).toHaveAttribute('data-matter', 'pencil')
  // Every draft is still in the list of strategies below.
  await expect(page.getByRole('region', { name: 'Your strategies' }).getByRole('link')).toHaveCount(drafts.length)
  await expectFirstScreen(page, ['h1', '.home-current', '#ideas-line', '.ideas-ways', '.home-line-plot', '.home-line figcaption'])

  await back.click()
  await expect(page).toHaveURL(new RegExp(`${several ? `/idea/${thought.idea_id}` : `/strategy/${drafts[0]!.strategy_id}`}$`))
})

test('with figures off there is no person and the page is otherwise the same; with figures on there is exactly one', async ({ page }) => {
  const sketch = () => page.evaluate(() => {
    const main = document.querySelector('main')!
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] }
    // The news column is left out: its headlines are the public feed's and can change between two loads.
    return {
      text: ['h1', '.home-current', '.ideas-compose', '.home-line', '.ideas-shelf > div:first-child'].map((part) => main.querySelector<HTMLElement>(part)?.innerText ?? ''),
      controls: [...main.querySelectorAll('a, button, textarea')].filter((el) => !el.closest('.ideas-papers') && !el.classList.contains('home-mark') && !el.classList.contains('home-today'))
        .map((el) => [el.tagName, el.getAttribute('aria-label') ?? el.textContent, ...box(el)].join('|')),
      onLine: [...main.querySelectorAll('.home-mark, .home-today')].map((el) => [el.getAttribute('aria-label'), el.getAttribute('href')].join('|')),
      plot: box(main.querySelector('.home-line-plot')!),
      strokes: main.querySelectorAll('.home-line svg > *:not(.figure)').length,
    }
  })
  await signUp(page)
  await page.goto('/home')
  await idea(page, ETH)
  await idea(page, BIOTECH)
  await seen(page)

  await openHome(page, '?figures=off')
  await expect(marks(page)).toHaveCount(2)
  await expect(page.locator('.figure')).toHaveCount(0)
  const off = await sketch()

  await openHome(page, '?figures=on')
  await expect(page.locator('.figure')).toHaveCount(1)
  // Decoration: inside the line's own drawing, hidden from assistive technology, and never in the pointer's way.
  await expect(page.locator('.home-line svg .figure')).toHaveAttribute('aria-hidden', 'true')
  expect(await page.locator('.figure').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
  const height = await page.locator('.figure').evaluate((el) => (el as SVGGElement).getBBox().height)
  expect(height).toBeGreaterThanOrEqual(30)
  expect(height).toBeLessThanOrEqual(56)
  expect(await sketch()).toEqual(off)

  // They walk the last steps to the open end, stop there, and read along while the reader writes.
  const fromEnd = async () => {
    const person = (await page.locator('.figure').boundingBox())!
    const end = (await today(page).boundingBox())!
    return Math.abs(person.x + person.width / 2 - (end.x + end.width / 2))
  }
  await expect.poll(fromEnd).toBeLessThan(60)
  // Being near the end is not yet standing: they have stopped once two looks, a moment apart, find them in one place.
  const moved = async () => { const before = await fromEnd(); await page.waitForTimeout(400); return Math.abs((await fromEnd()) - before) }
  await expect.poll(moved, { timeout: 15_000 }).toBeLessThan(3)
  expect(await fromEnd()).toBeLessThan(60)
  expect((await page.locator('.figure-sheet').getAttribute('d')) ?? '').toBe('')
  await writingLine(page).pressSequentially('I think gold holds up')
  await expect(page.locator('.figure-sheet')).toHaveAttribute('d', /Z$/)
  await expect(page.locator('.figure')).toHaveCount(1)
  // The today mark under them can still be pressed.
  await today(page).click()
  await expect(writingLine(page)).toBeFocused()
})

test('reduced motion: the line, its marks and the person are there at once and stay still', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signUp(page)
  await page.goto('/home')
  await idea(page, BIOTECH)
  await seen(page)

  await page.goto('/home?figures=on')
  await expect(emblem(page)).toBeVisible()
  await expect(marks(page)).toHaveCount(1)
  await expect(marks(page).first()).toHaveAttribute('data-on', '')
  await expect(today(page)).toHaveAttribute('data-on', '')
  await expect(page.locator('.figure')).toHaveCount(1)
  const frame = () => page.evaluate(() => ({
    line: document.querySelector('.home-line path.line')!.getAttribute('d'),
    marks: [...document.querySelectorAll<HTMLElement>('.home-mark, .home-today')].map((el) => el.style.transform),
    person: [...document.querySelectorAll('.figure path')].map((el) => el.getAttribute('d')).join('|'),
    moving: document.getAnimations().filter((a) => document.querySelector('.home-line')!.contains((a.effect as KeyframeEffect | null)?.target ?? null)).length,
  }))
  await expect.poll(async () => (await frame()).person.length).toBeGreaterThan(20)
  const before = await frame()
  // The pointer crosses the line, which would make pencil ring.
  const plot = (await page.locator('.home-line-plot').boundingBox())!
  await page.mouse.move(plot.x + 100, plot.y + 4)
  await page.mouse.move(plot.x + 180, plot.y + plot.height - 4, { steps: 8 })
  await page.waitForTimeout(700)
  const after = await frame()
  expect(after).toEqual(before)
  expect(before.moving).toBe(0)
  expect(before.line).toMatch(/^M/)
})

test('the pencil line is alive: it rings when the pointer crosses it', async ({ page }) => {
  await signUp(page)
  await openHome(page)
  /** How high the line is at a place across the plot, read from what is drawn. */
  const heightAt = (x: number) => page.locator('.home-line path.line').evaluate((el, x) => {
    const path = el as SVGPathElement
    const length = path.getTotalLength()
    let y = 0
    let gap = Infinity
    for (let i = 0; i <= 800; i++) {
      const p = path.getPointAtLength((length * i) / 800)
      if (Math.abs(p.x - x) < gap) { gap = Math.abs(p.x - x); y = p.y }
    }
    return y
  }, x)
  const plot = (await page.locator('.home-line-plot').boundingBox())!
  // At rest it only breathes, by a pixel or two.
  const resting = await heightAt(320)
  await page.waitForTimeout(400)
  expect(Math.abs((await heightAt(320)) - resting)).toBeLessThan(3)
  // The pointer comes down across it and carries it along.
  await page.mouse.move(plot.x + 320, plot.y + 2)
  await page.mouse.move(plot.x + 320, plot.y + plot.height - 2, { steps: 8 })
  await expect.poll(async () => Math.abs((await heightAt(320)) - resting), { intervals: [0, 30, 30, 60, 60, 100] }).toBeGreaterThan(4)
  // And it comes back to where it was.
  await page.mouse.move(plot.x + 320, plot.y + plot.height + 200)
  await expect.poll(async () => Math.abs((await heightAt(320)) - resting)).toBeLessThan(3)
})

test('the first screen fits and nothing scrolls sideways at 1280x720 and 1440x900', async ({ page }) => {
  await signUp(page)
  for (const size of SIZES) {
    await page.setViewportSize(size)
    await openHome(page, '?figures=on')
    await expectFirstScreen(page, ['h1', '#ideas-line', '.ideas-ways', '.home-line-plot', '.home-line figcaption'])
  }
  // The longest case for the first screen: an idea long enough to take both of its lines.
  await idea(page, 'I think the companies that make the picks and shovels for artificial intelligence will keep growing faster than the ones that only use it, at least for the next few years.')
  await seen(page)
  for (const size of SIZES) {
    await page.setViewportSize(size)
    await openHome(page, '?figures=on')
    await expect(page.getByRole('region', { name: 'Your current idea' })).toBeVisible()
    // Its words under the line are cut short before they reach the word at the far end.
    const words = (await page.locator('.home-line-words').boundingBox())!
    const todayWord = (await page.locator('.home-line-today').boundingBox())!
    expect(words.x + words.width).toBeLessThan(todayWord.x)
    await expect(page.locator('.home-line-words')).toContainText('Waiting for your answer')
    await expectFirstScreen(page, ['h1', '.home-current', '#ideas-line', '.ideas-ways', '.home-line-plot', '.home-line figcaption'])
    // The person stays inside the page and off the words.
    const person = (await page.locator('.figure').boundingBox())!
    expect(person.x + person.width).toBeLessThanOrEqual(size.width)
    const lastWay = (await page.locator('.ideas-ways .chip').last().boundingBox())!
    const under = (await page.locator('.home-line-under').boundingBox())!
    expect(person.y + person.height).toBeLessThanOrEqual(under.y + 1)
    expect(person.y >= lastWay.y + lastWay.height || person.x >= lastWay.x + lastWay.width).toBe(true)
  }
})

test('keyboard: the way back, the writing line, the ways in, then the marks in order and today', async ({ page }) => {
  await page.setViewportSize(SIZES[0])
  await signUp(page)
  await page.goto('/home')
  const first = await idea(page, ETH)
  await idea(page, BIOTECH)
  await seen(page)
  await openHome(page)

  await page.getByRole('link', { name: 'Continue this idea' }).focus()
  await page.keyboard.press('Tab')
  await expect(writingLine(page)).toBeFocused()
  // Nothing is written, so there is nothing to send and the button is passed over.
  for (const name of ['I have an idea', 'I want to trade', 'Inspire me', 'I\u2019m worried', 'Show me something interesting']) {
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name })).toBeFocused()
  }
  await page.keyboard.press('Tab')
  await expect(marks(page).nth(0)).toBeFocused()
  await expect(marks(page).nth(0)).toHaveAttribute('aria-label', /^Idea: \u201CIf ETH drops 3% today, buy \$100 of it\u201D\./)
  // Focus can be seen, and the focused mark's words are the ones under the line.
  expect(await marks(page).nth(0).evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid')
  await expect(page.locator('.home-line-words')).toContainText(ETH)
  await page.keyboard.press('Tab')
  await expect(marks(page).nth(1)).toBeFocused()
  await expect(page.locator('.home-line-words')).toContainText(BIOTECH)
  await page.keyboard.press('Tab')
  await expect(today(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(writingLine(page)).toBeFocused()

  // Enter on a mark goes where a click goes.
  await marks(page).nth(0).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/idea/${first.idea_id}$`))
})
