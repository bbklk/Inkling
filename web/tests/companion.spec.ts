import { writeFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'
import { INVESTOR_NAMES, QUOTES } from '../src/lib/quotes'

// The companion needs a mouse or trackpad: on a touch device it shows nothing, so the phone project has nothing to drive.
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The companion is for fine pointers only.')
})

/** Set INKLING_SHOTS to a folder to keep screenshots of each state. */
const SHOTS = process.env.INKLING_SHOTS
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

const card = (page: Page) => page.locator('.cmp-card[data-open]')
const control = (page: Page) => page.getByRole('button', { name: 'Sayings and cursor settings' })
const rootCursor = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).cursor)

/**
 * Makes sure the companion is on the page. Once the signed-in shell mounts it this does
 * nothing; before that it renders the component into a root of its own, sharing the app's
 * modules so the session and the stores are the same ones.
 */
async function mount(page: Page) {
  await page.locator('.topbar').waitFor()
  await page.evaluate(async () => {
    const text = async (url: string) => (await fetch(url)).text()
    const shell = (await text('/src/components/Shell.tsx')) + (await text('/src/app.tsx'))
    if (/Companion/.test(shell) || document.querySelector('[data-cmp-harness]')) return
    const main = await text('/src/main.tsx')
    const dep = (file: string) => main.match(new RegExp(`"(/node_modules/\\.vite/deps/${file}\\.js\\?v=[^"]+)"`))![1]!
    const React = (await import(/* @vite-ignore */ dep('react'))).default
    const { createRoot } = (await import(/* @vite-ignore */ dep('react-dom_client'))).default
    const { QueryClient, QueryClientProvider } = await import(/* @vite-ignore */ dep('@tanstack_react-query'))
    const { Companion } = await import(/* @vite-ignore */ '/src/components/Companion.tsx' as string)
    const host = document.createElement('div')
    host.dataset.cmpHarness = ''
    document.body.append(host)
    // Strict mode, as in the app, so effects are set up, torn down and set up again.
    createRoot(host).render(React.createElement(React.StrictMode, null, React.createElement(QueryClientProvider, { client: new QueryClient() }, React.createElement(Companion))))
  })
}

async function ensureMounted(page: Page) {
  await mount(page)
  await control(page).waitFor()
}

/** Calls `nudge` on the very module instance the page is running: the one the shell imported, or the one mounted above. */
async function nudge(page: Page, topic: string) {
  await page.evaluate(async (topic) => {
    let url = '/src/components/Companion.tsx'
    for (const file of ['/src/app.tsx', '/src/components/Shell.tsx']) {
      const imported = (await (await fetch(file)).text()).match(/"(\/src\/components\/Companion\.tsx[^"]*)"/)
      if (imported) url = imported[1]!
    }
    const mod = await import(/* @vite-ignore */ url)
    mod.nudge(topic)
  }, topic)
}

/** A fresh reader with `investor` saved in their profile, on the create page with the companion mounted. */
async function start(page: Page, investor: string | null, options: { fast?: boolean } = {}) {
  const user = await signUp(page)
  await page.goto('/home')
  await page.locator('.topbar').waitFor()
  if (investor !== null) {
    await apiFromPage(page, 'PUT', '/api/me/profile', { investor })
    const home = await apiFromPage<{ profile: Record<string, unknown> }>(page, 'GET', '/api/me/home')
    expect(home.profile.investor).toBe(investor)
  }
  await page.evaluate((fast) => {
    if (fast) localStorage.setItem('inkling.companion.test', '1')
    else localStorage.removeItem('inkling.companion.test')
  }, options.fast ?? false)
  await page.reload()
  await ensureMounted(page)
  return user
}

test('the chosen investor becomes the pointer, and the cursors that say something stay', async ({ page }) => {
  const user = await start(page, 'Jim Simons')

  // The root element carries the portrait as an image, with the ordinary cursor last.
  await expect(page.locator('html')).toHaveAttribute('data-cmp-cursor', 'on')
  const plain = await rootCursor(page)
  expect(plain).toMatch(/url\("data:image\/png;base64,[A-Za-z0-9+/=]{200,}"\) 7 7, auto$/)

  // Links and buttons get a second image that is not the same picture.
  const overLink = await page.locator('.wordmark').evaluate((el) => getComputedStyle(el).cursor)
  expect(overLink).toMatch(/url\("data:image\/png;base64,[^"]+"\) 7 7, pointer$/)
  expect(overLink.replace(/, pointer$/, '')).not.toBe(plain.replace(/, auto$/, ''))
  expect(await control(page).evaluate((el) => getComputedStyle(el).cursor)).toBe(overLink)

  // The caret in a field is untouched; text inherits the portrait.
  expect(await page.locator('textarea').first().evaluate((el) => getComputedStyle(el).cursor)).toBe('text')
  expect(await page.locator('h1').first().evaluate((el) => getComputedStyle(el).cursor)).toBe(plain)

  // Both images are small enough for a browser to accept: at most 128 device pixels across.
  const sizes = await page.evaluate(async () => {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--cmp-cursor')
    const urls = [...value.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!)
    return Promise.all([...new Set(urls)].map((src) => new Promise<number>((done) => {
      const img = new Image()
      img.onload = () => done(Math.max(img.naturalWidth, img.naturalHeight))
      img.src = src
    })))
  })
  expect(sizes.length).toBeGreaterThanOrEqual(1)
  for (const size of sizes) expect(size).toBeLessThanOrEqual(128)

  if (SHOTS) {
    // Screenshots leave the pointer out, so the two images are drawn into the page where a pointer would be.
    const images = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      const urls = (name: string) => [...style.getPropertyValue(name).matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!)
      const images = { plain: urls('--cmp-cursor'), press: urls('--cmp-cursor-point') }
      const place = (src: string, x: number, y: number) => {
        const img = new Image()
        img.src = src
        img.dataset.cmpShot = ''
        img.style.cssText = `position:fixed;left:${x - 7}px;top:${y - 7}px;width:61px;height:61px;z-index:99;pointer-events:none`
        document.body.append(img)
      }
      place(images.plain[0]!, 388, 232)
      place(images.press[0]!, 112, 396)
      place(images.plain[0]!, 760, 620)
      return images
    })
    writeFileSync(`${SHOTS}/cursor-images.json`, JSON.stringify(images))
    await shot(page, 'cursor-1440')
    await page.evaluate(() => document.querySelectorAll('[data-cmp-shot]').forEach((el) => el.remove()))
  }

  // A profile that still holds the older short key gets the same portrait.
  await page.route('**/api/me/home', async (route) => {
    try {
      const response = await route.fetch()
      const body = await response.json()
      await route.fulfill({ response, json: { ...body, profile: { ...body.profile, investor: 'simons' } } })
    } catch {
      // The page moved on while this request was in the air; there is nobody left to answer.
    }
  })
  await page.reload()
  await ensureMounted(page)
  await expect(page.locator('html')).toHaveAttribute('data-cmp-cursor', 'on')
  expect(await rootCursor(page)).toBe(plain)
  await page.unroute('**/api/me/home')

  // Turning the cursor off removes the image, and the choice is kept for this reader.
  await control(page).click()
  await page.getByRole('checkbox', { name: 'Portrait cursor' }).uncheck()
  await expect(page.locator('html')).not.toHaveAttribute('data-cmp-cursor', 'on')
  expect(await rootCursor(page)).toBe('auto')
  expect(await page.evaluate((name) => localStorage.getItem(`inkling.companion.prefs.${name}`), user.username)).toContain('"cursor":false')
  await page.reload()
  await ensureMounted(page)
  await page.waitForTimeout(400)
  expect(await rootCursor(page)).toBe('auto')
})

test('a saying appears by itself, names its source, changes and closes', async ({ page }) => {
  const user = await start(page, 'Jim Simons', { fast: true })

  await expect(card(page)).toBeVisible({ timeout: 6_000 })
  await expect(card(page).locator('.cmp-quote')).not.toBeEmpty()
  await expect(card(page).locator('.cmp-by b')).toHaveText('Jim Simons')
  await expect(card(page).locator('.cmp-by span')).toHaveText(/\S.*\b(19|20)\d{2}\b/)
  const first = await card(page).getAttribute('data-quote')
  expect(QUOTES.find((q) => q.id === first)?.investor).toBe('simons')

  // It is announced politely and does not take the keyboard.
  await expect(page.locator('.cmp-say')).toHaveAttribute('role', 'status')
  await expect(page.locator('.cmp-say')).toHaveAttribute('aria-live', 'polite')
  expect(await page.evaluate(() => document.activeElement === document.body || !document.activeElement?.closest('.cmp'))).toBe(true)

  // A source with an address opens in a new tab without handing over the opener.
  const link = card(page).locator('.cmp-by a')
  if (await link.count()) {
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noreferrer noopener')
  }
  await shot(page, 'card-1440')

  await card(page).getByRole('button', { name: 'Another' }).click()
  await expect(card(page)).not.toHaveAttribute('data-quote', first!)
  const second = await card(page).getAttribute('data-quote')
  expect(await page.evaluate((name) => JSON.parse(localStorage.getItem(`inkling.companion.seen.${name}`) ?? '[]'), user.username)).toEqual([first, second])

  // While the pointer rests on it, it stays.
  await card(page).hover()
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
  await expect(control(page)).toBeVisible()

  // Closing one does not bring the next straight away.
  await page.waitForTimeout(2_000)
  await expect(card(page)).toHaveCount(0)
})

test('sayings can be turned off, asked for, and turned back on', async ({ page }) => {
  const user = await start(page, 'Jim Simons', { fast: true })
  await expect(card(page)).toBeVisible({ timeout: 6_000 })

  // Opening the settings puts the saying away.
  await control(page).click()
  await expect(card(page)).toHaveCount(0)
  await expect(page.getByText('Words from public letters, books and talks. The people quoted have no connection to Inkling.')).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Sometimes' })).toBeChecked()
  await shot(page, 'settings-1440')
  await page.getByRole('radio', { name: 'Off' }).check()
  expect(await page.evaluate((name) => localStorage.getItem(`inkling.companion.prefs.${name}`), user.username)).toContain('"pace":"off"')
  await page.keyboard.press('Escape')
  await expect(page.locator('.cmp-menu')).toHaveCount(0)

  // Off: a fresh page stays quiet well past the moment a saying would have come.
  await page.reload()
  await ensureMounted(page)
  await page.waitForTimeout(4_000)
  await expect(card(page)).toHaveCount(0)
  await nudge(page, 'patience')
  await page.waitForTimeout(2_500)
  await expect(card(page)).toHaveCount(0)

  // The reader can still ask for one.
  await control(page).click()
  await expect(page.getByRole('radio', { name: 'Off' })).toBeChecked()
  await page.getByRole('button', { name: 'Hear one now' }).click()
  await expect(card(page)).toBeVisible()
  await card(page).getByRole('button', { name: 'Close' }).click()
  await expect(card(page)).toHaveCount(0)

  // And turn them back on.
  await control(page).click()
  await page.getByRole('radio', { name: 'Often' }).check()
  await page.keyboard.press('Escape')
  await expect(card(page)).toBeVisible({ timeout: 8_000 })
})

test('a nudge brings a saying on its topic, but not on the heels of another', async ({ page }) => {
  await page.clock.install()
  await start(page, 'George Soros', { fast: true })
  await expect(card(page)).toBeVisible({ timeout: 6_000 })
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)

  // One was shown moments ago: the nudge is dropped.
  await nudge(page, 'risk')
  await page.clock.runFor(3_000)
  await expect(card(page)).toHaveCount(0)

  // Nearly a minute later it is welcome, and arrives within two seconds.
  await page.clock.fastForward(50_000)
  await nudge(page, 'risk')
  await page.clock.runFor(2_000)
  await expect(card(page)).toBeVisible()
  const id = await card(page).getAttribute('data-quote')
  const shown = QUOTES.find((q) => q.id === id)
  expect(shown?.investor).toBe('soros')
  expect(shown?.topics).toContain('risk')
})

test('with Custom chosen the sayings come from all seven and each names who said it', async ({ page }) => {
  await start(page, 'Custom', { fast: true })
  await expect(page.locator('html')).toHaveAttribute('data-cmp-cursor', 'on')
  await expect(card(page)).toBeVisible({ timeout: 6_000 })
  const names = Object.values(INVESTOR_NAMES)
  const heard = new Set<string>()
  for (let i = 0; i < 12; i++) {
    const id = await card(page).getAttribute('data-quote')
    const quote = QUOTES.find((q) => q.id === id)!
    await expect(card(page).locator('.cmp-by b')).toHaveText(INVESTOR_NAMES[quote.investor])
    expect(names).toContain(INVESTOR_NAMES[quote.investor])
    expect(heard.has(id!)).toBe(false)
    heard.add(id!)
    await card(page).getByRole('button', { name: 'Another' }).click()
    await expect(card(page)).not.toHaveAttribute('data-quote', id!)
  }
  expect(new Set([...heard].map((id) => id.split('-')[0])).size).toBeGreaterThan(1)
  await shot(page, 'card-custom-1440')
})

test('with no investor chosen there is no portrait cursor, only the corner control', async ({ page }) => {
  await start(page, null)
  await page.waitForTimeout(500)
  await expect(page.locator('html')).not.toHaveAttribute('data-cmp-cursor', 'on')
  expect(await rootCursor(page)).toBe('auto')
  await expect(control(page)).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  await control(page).click()
  await expect(page.getByText('Words from seven investors')).toBeVisible()
})

test('on a touch device nothing of the companion is shown', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  await signUp(page)
  await page.goto('/home')
  await page.locator('.topbar').waitFor()
  await apiFromPage(page, 'PUT', '/api/me/profile', { investor: 'Jim Simons' })
  await page.evaluate(() => localStorage.setItem('inkling.companion.test', '1'))
  await page.reload()
  await page.locator('.topbar').waitFor()
  // Mounted the same way as elsewhere, but the control must never come.
  await mount(page)
  await page.waitForTimeout(2_500)
  await expect(page.locator('.cmp')).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveAttribute('data-cmp-cursor', 'on')
  await context.close()
})
