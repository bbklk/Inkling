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

/** The day count carries its number as data only once the server's replay for the current version is on screen. */
async function triggerDays(page: Page): Promise<number> {
  const days = page.getByTestId('trigger-days')
  await expect(days).toHaveAttribute('data-days', /^\d+$/, SLOW)
  return Number(await days.getAttribute('data-days'))
}

test.describe('strategy workbench', () => {
  test.setTimeout(150_000)

  test('an edit in the sentence becomes a new version with its own replay, and survives a reload', async ({ page }) => {
    await signUp(page)
    const id = await createStrategy(page)
    await page.goto(`/strategy/${id}`)

    await expect(page.getByRole('heading', { level: 1 })).toContainText('If ETH drops 3% today')
    const at3 = await triggerDays(page)
    await expect(page.getByText('Replay, not a trade.').first()).toBeVisible()
    await expect(page.getByTestId('version')).toHaveText('Version 1')
    await expect(page.getByRole('heading', { name: 'Day by day' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'The one run you would start' })).toBeVisible()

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

    const readout = page.getByTestId('readout')
    await expect(readout).toContainText('whole window')

    // Scrub with the slider: the moment, the price and the account value appear in words.
    const slider = page.getByRole('slider', { name: 'Moment in the replay' })
    await slider.focus()
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
    await expect(readout).toContainText(/By \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC ETH was \$/)
    await expect(readout).toContainText('test account was worth $')
    await expect(readout).toContainText(/met on \d+ of \d+ days/)
    await expect(readout).toContainText('Replay, not a trade.')

    // Play and pause.
    await page.getByRole('button', { name: 'Play backwards' }).click()
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible()
    await page.getByRole('button', { name: 'Pause' }).click()
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '5 times speed' }).click()
    await expect(page.getByRole('button', { name: '5 times speed' })).toHaveAttribute('aria-pressed', 'true')

    // A replayed trade can be chosen, and its reason is given in words.
    const trades = page.locator('.studio-trade')
    if (await trades.count()) {
      await page.getByRole('button', { name: 'Next trade' }).click()
      await expect(page.getByTestId('picked-trade')).toContainText('Reason recorded by the replay')
      await expect(readout).toContainText('Trade 1 of')
      await expect(page.locator('.studio-dot').first()).toHaveAttribute('aria-label', /(Bought|Sold) .* at \$.* UTC\./)
    }
    await page.getByRole('button', { name: 'Show the whole window' }).click()
    await expect(readout).toContainText('whole window')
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

    await page.getByRole('button', { name: 'Make it safer' }).click()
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
    await expect(page.getByTestId('note')).toContainText(/(no new version|nothing) was saved/, SLOW)
    await expect(version).toHaveText('Version 2')
    await words.fill('')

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
    await expect(way.getByRole('link', { name: 'Start a new testnet idea from your words' })).toHaveAttribute('href', `/home?idea=${encodeURIComponent(text)}`)

    // Nothing offers a way back: undo stops here, and the testnet version is a record that cannot be restored.
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()
    const first = page.locator('.studio-version-list > li[data-version="1"]')
    await expect(first.getByTestId('one-way')).toBeVisible()
    await expect(first.getByRole('button', { name: 'Restore as a new draft' })).toHaveCount(0)

    // It can still move on to watch only, and away from the testnet the amount may pass the testnet's limit.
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
    await expect(page.locator('.studio-chart .rule-line.inked')).toHaveCount(0)

    await page.getByRole('button', { name: 'Confirm and start' }).click()
    const main = page.locator('main')
    await expect(main).toHaveAttribute('data-moment', 'started', SLOW)
    await expect(main).not.toHaveAttribute('data-moment', 'started', SLOW)
    // The end state: a sentence with nothing left to change, and a rule line that is ink only.
    await expect(page.locator('.studio-chart .rule-line.inked')).toHaveCount(1)
    await expect(page.locator('.studio-chart .rule-line:not(.inked)')).toHaveCount(0)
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
    await page.getByRole('button', { name: 'Step forward' }).click()
    await expect(page.getByTestId('readout')).toContainText(/By \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/)
    // A jump lands at once.
    await page.getByRole('button', { name: 'Show the whole window' }).click()
    await expect(page.getByTestId('readout')).toContainText('whole window')

    // A change in words is never struck or inked: the sentence reads the new rule and nothing is marked.
    await page.getByRole('button', { name: 'Make it safer' }).click()
    await expect(page.getByTestId('version')).toHaveText('Version 2', SLOW)
    await expect(page.getByTestId('plan-sentence')).toContainText('$50')
    await expect(page.locator('.studio-sentence [data-rw]')).toHaveCount(0)
    await expect(page.locator('.studio-sentence')).not.toHaveAttribute('data-rewriting', /./)
  })
})
