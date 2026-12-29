import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'

interface Question { field: string; question: string; options: string[] }
interface IdeaShape { idea_id: string; question: Question | null }

const rid = () => Math.random().toString(36).slice(2, 14)

/** Builds a draft through the API: write the idea, take the first option of every question, ask for strategies. */
async function createStrategy(page: Page, text = 'If ETH drops 3% today, buy $100 of it.'): Promise<string> {
  let idea = await apiFromPage<IdeaShape>(page, 'POST', '/api/ideas', { text, request_id: rid() })
  for (let i = 0; idea.question && i < 8; i++) {
    idea = await apiFromPage<IdeaShape>(page, 'POST', `/api/ideas/${idea.idea_id}/answers`, {
      request_id: rid(), field: idea.question.field, answer: idea.question.options[0],
    })
  }
  const made = await apiFromPage<{ strategies: { strategy_id: string }[] }>(page, 'POST', `/api/ideas/${idea.idea_id}/strategies`, { request_id: rid() })
  return made.strategies[0]!.strategy_id
}

const SLOW = { timeout: 45_000 }
const dropToken = (page: Page) => page.getByRole('slider', { name: 'Drop that triggers the rule, in percent' })

/** What is put away lies on a layer behind a tab on the stage's edge. Safe to call when the layer is already forward. */
async function bring(page: Page, name: 'Figures' | 'Method' | 'Versions' | 'Publish') {
  const tab = page.getByRole('button', { name, exact: true })
  if ((await tab.getAttribute('aria-expanded')) !== 'true') await tab.click()
  await expect(tab).toHaveAttribute('aria-expanded', 'true')
}

/** The changes the server is known to understand are offered once the reader comes to the words field. */
async function suggest(page: Page, name: string) {
  await page.getByLabel('Change it in words').focus()
  await page.getByRole('button', { name, exact: true }).click()
}

/** The day count carries its number as data only once the server's replay for the current version is on screen. */
async function triggerDays(page: Page): Promise<number> {
  const days = page.getByTestId('trigger-days')
  await expect(days).toHaveAttribute('data-days', /^\d+$/, SLOW)
  return Number(await days.getAttribute('data-days'))
}

test.describe('strategy studio', () => {
  test.setTimeout(150_000)

  test('an edit in the sentence becomes a new version with its own replay, and survives a reload', async ({ page }) => {
    await signUp(page)
    const id = await createStrategy(page)
    await page.goto(`/strategy/${id}`)

    await expect(page.getByRole('heading', { level: 1 })).toContainText('If ETH drops 3% today')
    const at3 = await triggerDays(page)
    await expect(page.getByText('Replay, not a trade.').first()).toBeVisible()
    await expect(page.getByTestId('version')).toHaveText('Version 1')
    // The run's figures are on the first screen, each with what it is a figure of.
    const strip = page.getByTestId('strip')
    await expect(strip).toContainText(/Return on the \$100 it uses/)
    await expect(strip).toContainText(/Effect on the whole \$[\d,]+ test account/)
    await expect(strip).toContainText('Deepest loss of the account')
    await expect(strip).toContainText(/Fills\s*\d/)
    // The full argument is put away until it is asked for, and goes back with Escape.
    await bring(page, 'Figures')
    await expect(page.getByRole('heading', { name: 'Day by day' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'The one run you would start' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('heading', { name: 'Day by day' })).toBeHidden()

    // Four keyboard steps of half a point: 3% to 5%. The picture answers before the server does.
    const drop = dropToken(page)
    await expect(drop).toHaveText('3%')
    await drop.focus()
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
    await expect(drop).toHaveText('5%')
    // The replay carries each day's open and low, so the count at 5% is exact before the server replays it.
    const days = page.getByTestId('trigger-days')
    await expect(days).toContainText(/met on \d+ of \d+ days at 5%/)
    const counted = Number(((await days.textContent()) ?? '').match(/met on (\d+) of/)?.[1])
    await expect(page.getByRole('slider', { name: /Drag the line up or down/ })).toHaveAttribute('aria-valuenow', '5')

    // On a slow machine the four steps can be saved as more than one version. What matters is the rule that ends up saved.
    const change = page.getByTestId('change')
    await expect(change.locator('.diff ins')).toContainText('5%', SLOW)
    const at5 = await triggerDays(page)
    const saved = (await page.getByTestId('version').textContent()) ?? ''
    expect(saved).toMatch(/^Version [2-5]$/)
    expect(at5).toBeLessThanOrEqual(at3)
    expect(at5).toBe(counted)
    await expect(change).toContainText(saved)
    await expect(change.locator('.diff del')).toContainText('%')
    await expect(page.getByTestId('replay-stale')).toHaveCount(0)

    await page.reload()
    await expect(page.getByTestId('version')).toHaveText(saved, SLOW)
    await expect(dropToken(page)).toHaveText('5%')
    expect(await triggerDays(page)).toBe(at5)
    await expect(page.getByTestId('change').locator('.diff ins')).toContainText('5%')
    await expect(page.getByText('Replay, not a trade.').first()).toBeVisible()
    // The record lists the latest three versions until the whole of it is asked for.
    await expect(page.locator('.studio-version-list > li')).toHaveCount(Math.min(3, Number(saved.replace('Version ', ''))))
  })

  test('the time machine steps through the replay, and ranges say what is available', async ({ page }) => {
    await signUp(page)
    const id = await createStrategy(page)
    await page.goto(`/strategy/${id}`)
    await triggerDays(page)

    // At rest the playhead is at the end: the result of the whole window rides on the line, money first.
    const readout = page.getByTestId('readout')
    await expect(readout).toHaveAttribute('data-at', 'end')
    await expect(readout).toContainText(/^[+\u2212-]?\$[\d,.]+\s+over the last 30 days, replayed/)

    // The wheel is a slider: a bar at a time with the arrow keys. The result so far is said with its moment.
    const slider = page.getByRole('slider', { name: 'Moment in the replay' })
    await slider.focus()
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
    await expect(readout).toHaveAttribute('data-at', 'pen')
    await expect(readout).toContainText(/so far in this replay, by \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/)
    await expect(slider).toHaveAttribute('aria-valuetext', /\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC, ETH at \$/)
    await expect(page.locator('.studio-caption')).toContainText('Replay, not a trade.')

    // Transport keys stay down while they are engaged, and come up when pressed again.
    const reverse = page.getByRole('button', { name: 'Reverse' })
    await reverse.click()
    await expect(reverse).toHaveAttribute('aria-pressed', 'true')
    await reverse.click()
    await expect(reverse).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: 'Half speed' }).click()
    await expect(page.getByRole('button', { name: 'Half speed' })).toHaveAttribute('aria-pressed', 'true')
    // From the first bar, so the end of the window is far away while it plays.
    await slider.press('Home')
    const play = page.getByRole('button', { name: 'Play', exact: true })
    await play.click()
    await expect(play).toHaveAttribute('aria-pressed', 'true')
    await slider.focus()
    await page.keyboard.press(' ')
    await expect(play).toHaveAttribute('aria-pressed', 'false')

    // A replayed trade can be gone to, and its reason is given in words.
    const trades = page.locator('.studio-trade')
    if (await trades.count()) {
      await slider.press('End')
      await page.getByRole('button', { name: 'Previous trade' }).click()
      await expect(page.getByTestId('picked-trade')).toContainText('Reason recorded by the replay', SLOW)
      await expect(page.getByTestId('picked-trade')).toContainText(/Replayed trade \d+ of \d+/)
      await expect(page.locator('.studio-dot').first()).toHaveAttribute('aria-label', /(Bought|Sold) .* at \$.* UTC\./)
      // So can the deepest loss of the run, which the server names.
      const deepest = page.getByRole('button', { name: 'Deepest loss' })
      if (await deepest.isEnabled()) {
        await deepest.click()
        await expect(page.getByTestId('landmark').or(page.getByTestId('picked-trade'))).toBeVisible(SLOW)
      }
    }
    await bring(page, 'Figures')
    await page.getByRole('button', { name: 'Show the whole window' }).click()
    await expect(readout).toHaveAttribute('data-at', 'end', SLOW)
    await page.keyboard.press('Escape')
    if (await trades.count()) {
      // Each dot on the chart is a real control: focusing it gives the same reason in words.
      await expect(page.getByTestId('picked-trade')).toHaveCount(0)
      await page.locator('.studio-dot').first().focus()
      await expect(page.getByTestId('picked-trade')).toContainText('Replayed trade 1 of')
    }

    // A range the server cannot serve is named as such, and the last good range stays.
    await page.getByRole('button', { name: '90 days' }).click()
    await expect(page.getByTestId('range-note')).toContainText('90 days is not available for ETH', SLOW)
    await expect(page.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true')

    await page.getByRole('button', { name: '7 days' }).click()
    await expect(page.getByTestId('trigger-days')).toContainText(/of 7 days/, SLOW)
    await expect(page).toHaveURL(/days=7/)
    await page.reload()
    await expect(page.getByTestId('trigger-days')).toContainText(/of 7 days/, SLOW)
  })

  test('words, undo, redo and restore each save a new version and show what changed', async ({ page }) => {
    await signUp(page)
    const id = await createStrategy(page)
    await page.goto(`/strategy/${id}`)
    await triggerDays(page)
    const version = page.getByTestId('version')
    const change = page.getByTestId('change')
    const sentence = page.getByTestId('plan-sentence')

    await suggest(page, 'Make it safer')
    await expect(version).toHaveText('Version 2', SLOW)
    await expect(change).toContainText('from your words “Make it safer”')
    await expect(change.locator('.diff')).toHaveCount(2)
    // The change is written into the sentence where it stands; what counts is how it reads once it has settled.
    await expect(sentence).toContainText('$50')
    await expect(sentence).toContainText('3% loss')
    await expect(page.locator('.studio-sentence [data-rw]')).toHaveCount(0)
    await expect(page.locator('.studio-sentence')).not.toHaveAttribute('data-rewriting', /./)
    await triggerDays(page)

    // Words the server cannot read save nothing, say so, and stay in the field to be rephrased.
    const words = page.getByLabel('Change it in words')
    await words.fill('Paint it blue')
    await page.getByRole('button', { name: 'Change it', exact: true }).click()
    await expect(page.getByTestId('note')).toContainText('did not become a change, so nothing was saved', SLOW)
    await expect(version).toHaveText('Version 2')
    await expect(words).toHaveValue('Paint it blue')

    // Words that ask for what the rule already says save nothing either.
    await words.fill('Add a stop loss')
    await page.getByRole('button', { name: 'Change it', exact: true }).click()
    await expect(page.getByTestId('note')).toContainText(/(no new version|nothing) was saved/i, SLOW)
    await expect(version).toHaveText('Version 2')
    await words.fill('')

    // The record of versions is put away behind its tab.
    await bring(page, 'Versions')
    await page.getByRole('button', { name: /^Undo, back to version 1/ }).click()
    await expect(version).toHaveText('Version 3', SLOW)
    await expect(sentence).toContainText('$100')
    await expect(change).toContainText('undid back to version 1')
    await triggerDays(page)

    await page.getByRole('button', { name: /^Redo, forward to version 2/ }).click()
    await expect(version).toHaveText('Version 4', SLOW)
    await expect(sentence).toContainText('$50')
    await triggerDays(page)

    // The record shows the latest versions until the whole of it is asked for.
    await expect(page.locator('.studio-version-list > li')).toHaveCount(3)
    await page.getByRole('button', { name: 'Show all 4 versions' }).click()

    // Compare an old version with the current one, then bring it back as a new draft.
    const first = page.locator('.studio-version-list > li[data-version="1"]')
    await first.getByRole('button', { name: 'Compare with current' }).click()
    await expect(first.locator('.diff')).toHaveCount(2)
    await first.getByRole('button', { name: 'Restore as a new draft' }).click()
    await expect(version).toHaveText('Version 5', SLOW)
    await expect(change).toContainText('brought back version 1 as a new draft')
    await expect(page.locator('.studio-version-list > li')).toHaveCount(5)
    await expect(page.locator('.studio-version-list > li').first()).toContainText('Current')
  })

  test('the line on the chart moves the number in the sentence, and a conflict loads the latest version', async ({ page }) => {
    await signUp(page)
    const id = await createStrategy(page)
    await page.goto(`/strategy/${id}`)
    await triggerDays(page)
    const version = page.getByTestId('version')
    const drop = dropToken(page)

    // Drag the pencil line down: the sentence follows while the pointer is still down.
    const handle = page.getByRole('slider', { name: /Drag the line up or down/ })
    const box = (await handle.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + 28, { steps: 7 })
    await expect(drop).not.toHaveText('3%')
    const live = (await drop.textContent()) ?? ''
    expect(Number(live.replace('%', ''))).toBeGreaterThan(3)
    const days = page.getByTestId('trigger-days')
    await expect(days).toContainText(/would be met on \d+ of \d+ days at [\d.]+%\. Let go/)
    const counted = Number(((await days.textContent()) ?? '').match(/met on (\d+) of/)?.[1])
    await page.mouse.up()
    await expect(version).toHaveText('Version 2', SLOW)
    await expect(drop).toHaveText(live)
    // The count made while dragging and the server's replay of the saved version agree.
    expect(await triggerDays(page)).toBe(counted)

    // The server says the version moved: nothing is retried, the latest version is loaded and the reader is told.
    await page.route('**/api/strategies/*/versions', (route) => route.fulfill({
      status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'Reload the latest version' }),
    }), { times: 1 })
    await page.locator('.studio-parts').getByRole('button', { name: 'Add a stop loss' }).click()
    await expect(page.getByTestId('note')).toContainText('latest version has been loaded', SLOW)
    await expect(version).toHaveText('Version 2')
    await expect(page.getByTestId('plan-sentence')).not.toContainText('loss')

    // The same edit goes through once the conflict is out of the way.
    await page.locator('.studio-parts').getByRole('button', { name: 'Add a stop loss' }).click()
    await expect(version).toHaveText('Version 3', SLOW)
    await expect(page.getByTestId('plan-sentence')).toContainText('3% loss')
    await expect(page.locator('.studio-parts').getByRole('button', { name: 'Remove the stop loss' })).toBeVisible()
  })

  test('a rule can leave the testnet but nothing can be moved onto it', async ({ page }) => {
    const text = 'If ETH drops 3% today, buy $100 of it.'
    await signUp(page)
    const id = await createStrategy(page, text)
    await page.goto(`/strategy/${id}`)
    await triggerDays(page)

    const version = page.getByTestId('version')
    const where = page.getByLabel('Where it runs')
    const sentence = page.getByTestId('plan-sentence')
    await expect(sentence).toContainText('the Hyperliquid testnet')
    await expect(page.getByTestId('testnet-way')).toContainText('one way')

    await where.selectOption('Simulation')
    await expect(version).toHaveText('Version 2', SLOW)
    await expect(sentence).toContainText('as a simulation')
    await triggerDays(page)

    // The testnet is no longer among the places it can run, and one line says why and where to go instead.
    await expect(where.locator('option')).toHaveCount(2)
    await expect(where.locator('option[value="Testnet"]')).toHaveCount(0)
    const way = page.getByTestId('testnet-way')
    await expect(way).toContainText('can never become a testnet order')
    await page.getByRole('button', { name: 'About this rule' }).click()
    await expect(way.getByRole('link', { name: 'Start a new testnet idea from your words' })).toHaveAttribute('href', `/home?idea=${encodeURIComponent(text)}`)
    await page.keyboard.press('Escape')

    // Nothing offers a way back: undo stops here, and the testnet version is a record that cannot be restored.
    await bring(page, 'Versions')
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()
    const first = page.locator('.studio-version-list > li[data-version="1"]')
    await expect(first.getByTestId('one-way')).toBeVisible()
    await expect(first.getByRole('button', { name: 'Restore as a new draft' })).toHaveCount(0)

    // It can still move on to watch only, and away from the testnet the amount may pass the testnet's limit.
    await page.keyboard.press('Escape')
    const amount = page.getByRole('slider', { name: 'Amount, in dollars of test money' })
    await amount.focus()
    await page.keyboard.press('ArrowRight')
    await expect(amount).toHaveText('$110')
    await expect(version).toHaveText('Version 3', SLOW)
    await where.selectOption('Watch')
    await expect(version).toHaveText('Version 4', SLOW)
    await expect(sentence).toContainText('watch only')
    await expect(where.locator('option[value="Testnet"]')).toHaveCount(0)
  })

  test('confirming a simulation marks the moment on the page, then leaves the rule in ink', async ({ page }) => {
    await signUp(page)
    const id = await createStrategy(page)
    await page.goto(`/strategy/${id}`)
    await triggerDays(page)
    await page.getByLabel('Where it runs').selectOption('Simulation')
    await expect(page.getByTestId('version')).toHaveText('Version 2', SLOW)
    await triggerDays(page)
    const ruleLine = page.getByTestId('rule-line')
    await expect(ruleLine).toHaveAttribute('data-matter', 'pencil')

    // The one next action follows the state: replay it, then review and confirm.
    const next = page.getByTestId('next-action')
    await expect(next).toHaveText('Replay it', SLOW)
    await next.click()
    await expect(next).toHaveText('Review and confirm')
    await next.click()
    await expect(page.getByRole('heading', { name: 'Review your strategy' })).toBeVisible()
    const start = page.getByTestId('start')
    await expect(start).not.toHaveAttribute('aria-disabled', 'true', SLOW)
    await start.click()
    const main = page.locator('main')
    await expect(main).toHaveAttribute('data-moment', 'started', SLOW)
    await expect(main).not.toHaveAttribute('data-moment', 'started', SLOW)
    // The end state: a sentence with nothing left to change, a rule line that is ink only, and the way to see it run.
    await expect(ruleLine).toHaveCount(1)
    await expect(ruleLine).toHaveAttribute('data-matter', 'ink')
    await expect(page.locator('[data-slot="running"]')).toBeVisible()
    await expect(next).toHaveText(/See it run|Put it away/)
    await expect(page.getByTestId('plan-sentence').locator('.tok')).toHaveCount(0)
    await expect(page.locator('.studio-caption')).toContainText('was confirmed on')
  })

  test('an address that is not one of your strategies says so and offers a way on', async ({ page }) => {
    await signUp(page)
    await page.goto('/strategy/not-a-strategy')
    await expect(page.getByRole('alert')).toContainText(/could not be (found|loaded)/, SLOW)
    await expect(page.getByRole('link', { name: 'Write a new idea' })).toBeVisible()
  })

  test('with reduced motion the replay steps and a change simply reads the new rule', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await signUp(page)
    const id = await createStrategy(page)
    await page.goto(`/strategy/${id}`)
    await triggerDays(page)
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toHaveCount(0)
    // The playhead rests at the end, so the step that can be taken is a day back.
    await expect(page.getByRole('button', { name: 'Step forward' })).toBeDisabled()
    await page.getByRole('button', { name: 'Step back' }).click()
    await expect(page.getByTestId('readout')).toContainText(/so far in this replay, by \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/)
    // A jump lands at once.
    await page.getByRole('button', { name: 'Step forward' }).click()
    await expect(page.getByTestId('readout')).toHaveAttribute('data-at', 'end')

    // A change in words is never struck or inked: the sentence reads the new rule and nothing is marked.
    await suggest(page, 'Make it safer')
    await expect(page.getByTestId('version')).toHaveText('Version 2', SLOW)
    await expect(page.getByTestId('plan-sentence')).toContainText('$50')
    await expect(page.locator('.studio-sentence [data-rw]')).toHaveCount(0)
    await expect(page.locator('.studio-sentence')).not.toHaveAttribute('data-rewriting', /./)
  })
})
