import { expect, test, type Page } from '@playwright/test'
import { logIn, signUp } from './helpers'

/** Notes, from before the page loads, whether the pen ever set out. Nothing here depends on how long it takes. */
async function watchArrival(page: Page) {
  await page.addInitScript(() => {
    const seen = { arrival: false }
    ;(window as unknown as { __welcome: typeof seen }).__welcome = seen
    new MutationObserver(() => { if (document.querySelector('.wel-plot.is-arriving')) seen.arrival = true })
      .observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
  })
}
const sawArrival = (page: Page) => page.evaluate(() => (window as unknown as { __welcome: { arrival: boolean } }).__welcome.arrival)

/** The settled answer is the one a screen reader hears: it changes only when the server has replied. */
const settledAnswer = (page: Page) => page.locator('.wel-settled')

async function daysMet(page: Page): Promise<number> {
  const text = (await settledAnswer(page).textContent()) ?? ''
  if (text.includes('on no day')) return 0
  if (text.includes('its day began once')) return 1
  return Number(text.match(/on (\d+) days?\./)?.[1] ?? Number.NaN)
}

test('the welcome curve answers a dragged number before any sign-up', async ({ page }) => {
  await watchArrival(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'What if you were right?' })).toBeVisible()
  const drop = page.getByRole('slider', { name: 'How far it falls below where its day began, in percent' })
  await expect(drop).toHaveText('3.0%')

  // Left alone, the pen draws the line and the answer settles on the server's replay.
  const settled = settledAnswer(page)
  await expect(settled).toContainText('Over the last 30 days, ETH fell 3.0% below where its day began', { timeout: 30_000 })
  await expect(settled).toContainText('The first time, $100 would')
  await expect(page.locator('.wel-money')).toBeVisible()
  await expect(page.locator('.wel-plot').getByText(/at the end$/)).toBeVisible()
  expect(await sawArrival(page)).toBe(true)
  const atThree = await daysMet(page)
  expect(atThree).toBeGreaterThanOrEqual(0)

  // Keyboard: five steps down makes the rule easier to meet, so it can only be met on the same days or more.
  await drop.focus()
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
  await expect(drop).toHaveText('2.5%')
  await expect(page).toHaveURL(/drop=2\.5/)
  await expect(settled).toContainText('fell 2.5% below', { timeout: 20_000 })
  const atEasier = await daysMet(page)
  expect(atEasier).toBeGreaterThanOrEqual(atThree)

  // Pointer: while the number is held the count is the browser's own, in pencil, and nothing is asked of the server.
  const asked: string[] = []
  page.on('request', (request) => { if (request.url().includes('/api/preview/replay')) asked.push(request.url()) })
  const box = (await drop.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 120, y, { steps: 12 })
  await expect(drop).not.toHaveText('2.5%')
  await expect(page.locator('.wel-figure.is-pencil')).toBeVisible()
  await expect(page.getByText('Let go to replay it.')).toBeVisible()
  expect(asked).toHaveLength(0)

  // Letting go asks once, and the answer settles on what the server found.
  await page.mouse.up()
  const dragged = ((await drop.textContent()) ?? '').trim()
  await expect(settled).toContainText(`fell ${dragged} below`, { timeout: 20_000 })
  expect(asked).toHaveLength(1)
  expect(asked[0]).toContain(`drop_pct=${dragged.replace('%', '').replace(/\.0$/, '')}`)
  await expect(page.locator('.wel-figure.is-pencil')).toHaveCount(0)
  expect(await daysMet(page)).toBeLessThanOrEqual(atEasier)

  // The label, the source and the dates stay with the picture.
  const source = page.locator('.wel-source')
  await expect(source).toContainText('Replay, not a trade.')
  await expect(source).toContainText('ETH prices from')
  await expect(source).toContainText('30 complete UTC days')
  await expect(source).toContainText('Test money only.')

  // Another asset, a shorter window and a different holding period are answered too, and all land in the address bar.
  await page.getByLabel('Which asset').selectOption('BTC')
  await expect(source).toContainText('BTC prices from', { timeout: 20_000 })
  await page.getByLabel('How far back to look').selectOption('24h')
  await expect(source).toContainText('one complete UTC day', { timeout: 20_000 })
  await page.getByLabel('When to sell').selectOption('1h')
  await expect(settled).toContainText('Over the last 24 hours, BTC fell', { timeout: 20_000 })
  await expect(page).toHaveURL(/symbol=BTC/)
  await expect(page).toHaveURL(/span=24h/)
  await expect(page).toHaveURL(/hold=1h/)
})

test('with reduced motion the welcome page is shown finished, with no pen', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await watchArrival(page)
  await page.goto('/?drop=4.5&symbol=ETH&span=30d&hold=1d')
  await expect(page.getByRole('slider', { name: 'How far it falls below where its day began, in percent' })).toHaveText('4.5%')
  await expect(page.locator('.wel-plot .curve')).toBeVisible({ timeout: 30_000 })

  // The end state comes with the curve: the end label, the count and the money, and the settled answer.
  await expect(page.locator('.wel-plot').getByText(/at the end$/)).toBeVisible()
  await expect(page.locator('.wel-counted')).toBeVisible()
  await expect(page.locator('.wel-money')).toBeVisible()
  await expect(settledAnswer(page)).toContainText('Over the last 30 days, ETH fell 4.5% below where its day began')
  expect(await sawArrival(page)).toBe(false)
})

test('sign up, reload, log out and log back in', async ({ page }) => {
  const user = await signUp(page)
  await page.goto('/account')
  await expect(page.getByText(user.username).first()).toBeVisible()
  await page.reload()
  await expect(page).toHaveURL(/\/account/)
  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page).toHaveURL(/\/$|\/\?/)
  await logIn(page, user)
  await expect(page).toHaveURL(/\/home/)
})
