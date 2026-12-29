import { readFileSync } from 'node:fs'
import { expect, test, type Page, type Request } from '@playwright/test'
import { apiFromPage, newUser, signUp, type TestUser } from './helpers'

interface Investor { id: string; lens: string; investor: string }
interface Persona { investor: string | null; risk_label: string; first_idea: string; explanation: string }

/** The server's name for an investor's method, as the page should word it after "you’re". */
async function methodOf(page: Page, investor: string) {
  const entry = (await apiFromPage<Investor[]>(page, 'GET', '/api/investors')).find((i) => i.investor === investor)!
  const noun = entry.lens.replace(/^The /, '')
  return { lens: entry.lens, said: `${/^[AEIOU]/.test(noun) ? 'an' : 'a'} ${noun}.` }
}
const personaOf = (page: Page) => apiFromPage<Persona>(page, 'GET', '/api/me/persona')

/**
 * A new reader with the companion's sayings switched off, so that one arriving on its own
 * schedule never covers a control the test is about to press.
 */
async function quietUser(page: Page, stay = false): Promise<TestUser> {
  const user = newUser()
  await page.addInitScript((key) => localStorage.setItem(key, JSON.stringify({ pace: 'off', cursor: true })), `inkling.companion.prefs.${user.username}`)
  return signUp(page, user, stay)
}

/** Chooses an answer and waits until the server has stored it. */
async function choose(page: Page, name: string | RegExp) {
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/me/profile') && r.request().method() === 'PUT')
  await page.getByRole('button', { name }).click()
  expect((await saved).ok()).toBe(true)
}

/** The save of one profile field, to await after the click that causes it. */
const putOf = (page: Page, field: string) =>
  page.waitForResponse((r) => r.url().endsWith('/api/me/profile') && r.request().method() === 'PUT' && field in (r.request().postDataJSON() ?? {}))

const question = (page: Page) => page.getByRole('heading', { level: 1 })
const soFar = (page: Page) => page.getByRole('complementary', { name: 'Your profile so far' })
const answers = (page: Page) => page.getByRole('region', { name: 'Your answers' })
const reveal = (page: Page) => page.locator('.onb-reveal')
/** The card, and the parts of its front that the tests read. */
const card = (page: Page) => page.getByRole('group', { name: /card, showing its (front|back)/ })
const caption = (page: Page) => card(page).locator('[data-part="caption"]')
const serial = (page: Page) => card(page).locator('[data-part="serial"]')
const firstIdea = (page: Page) => page.getByRole('region', { name: 'A first idea' })
const how = (page: Page) => page.getByRole('region', { name: 'How you invest' })
/** The sequence has ended, however it ended. */
const settled = (page: Page) => expect(reveal(page)).not.toHaveAttribute('data-play', /./, { timeout: 20_000 })

test('six answers survive a reload and become the profile the server describes', async ({ page }) => {
  // The whole journey in one go: six saves, two reloads and the profile twice.
  test.slow()
  // A new account lands on the questions.
  const user = await quietUser(page, true)

  await expect(page.getByText('1 of 6')).toBeVisible()
  await expect(question(page)).toHaveText(`How familiar are you with investing, ${user.username}?`)
  await choose(page, 'I invest regularly.')

  await expect(page.getByText('2 of 6')).toBeVisible()
  // The new question takes the focus, so a keyboard or screen reader starts from it.
  await expect(question(page)).toBeFocused()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await expect(question(page)).toHaveText('Roughly how much do you have available to invest?')
  await expect(page.getByText('It has nothing to do with the test money in your account.')).toBeVisible()
  await choose(page, '$10,000\u2013100,000')

  await expect(question(page)).toHaveText('What brings you here?')
  await choose(page, 'Test my ideas.')
  await expect(page.getByText('4 of 6')).toBeVisible()

  // Leaving half-way: the same address, and the bare address as another device would open it.
  await page.reload()
  await expect(page.getByText('4 of 6')).toBeVisible()
  await page.goto('/onboarding')
  await expect(page.getByText('4 of 6')).toBeVisible()
  await expect(question(page)).toHaveText('What sounds most like you?')
  for (const kept of ['invest regularly', '$10,000\u2013100,000', 'test my ideas']) {
    await expect(soFar(page).getByRole('link', { name: new RegExp(kept.replace('$', '\\$')) })).toBeVisible()
  }
  await soFar(page).getByRole('link', { name: /invest regularly/ }).click()
  await expect(page.getByRole('button', { name: 'I invest regularly.', pressed: true })).toBeVisible()
  // An answered question moves on to the next open one without saving again.
  await page.getByRole('link', { name: 'Keep this answer' }).click()

  await expect(question(page)).toHaveText('What sounds most like you?')
  await choose(page, 'Find patterns in data.')

  // The fifth question plays its scene first, then asks.
  await expect(page.getByText('5 of 6')).toBeVisible()
  await expect(page.getByText('You put $1,000 into something you believe in.')).toBeVisible()
  await expect(page.getByText('Example, not real prices.')).toBeVisible()
  await expect(page.getByRole('img', { name: /not real prices: \$1,000 falls to \$850/ })).toBeVisible()
  await expect(question(page)).toHaveText('You\u2019re down 15%. What\u2019s your next move?')
  await expect(page.getByText('Down 15%', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Play again' }).click()
  await expect(page.getByRole('button', { name: 'Wait it out.' })).toBeVisible()
  await choose(page, 'Wait it out.')

  await expect(question(page)).toHaveText('Who would you want on your investment team?')
  await choose(page, /^Jim Simons/)

  // The reveal: the name of the method is the catalogue's, the rest is what the server says of this profile.
  const simons = await methodOf(page, 'Jim Simons')
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re ${simons.said}`)
  await expect(caption(page)).toContainText('Jim Simons')
  await expect(caption(page)).toContainText(simons.lens)
  await expect(page.getByRole('img', { name: /an emblem drawn from your name and answers/ })).toBeVisible()
  await expect(page.getByText('not price data')).toBeVisible()
  await settled(page)

  const persona = await personaOf(page)
  expect(persona.investor).toBe('Jim Simons')
  await expect(how(page)).toContainText(simons.lens)
  await expect(how(page)).toContainText(persona.risk_label)
  await expect(how(page)).toContainText(persona.explanation)
  // The server's own description of this method, from its public catalogue.
  await expect(how(page).getByText(/Inkling will ask:/)).toBeVisible()
  await expect(firstIdea(page).getByText(`\u201c${persona.first_idea}\u201d`)).toBeVisible()
  const href = (await page.getByRole('link', { name: 'Start with this idea' }).getAttribute('href'))!
  expect(href).toBe(`/home?idea=${encodeURIComponent(persona.first_idea)}`)
  expect(new URL(href, 'http://localhost').searchParams.get('idea')).toBe(persona.first_idea)
  await expect(page.getByRole('link', { name: 'Write my own' })).toHaveAttribute('href', '/home')

  const stored = await apiFromPage<{ profile: Record<string, unknown> }>(page, 'GET', '/api/me/home')
  expect(stored.profile).toMatchObject({
    experience: 'regular', assets: '10k_100k', goal: 'test', philosophy: 'Find patterns in data.', reaction: 'wait', investor: 'Jim Simons',
  })

  // The card is an object. Its serial is the day and four characters made from the answers.
  const printed = (await serial(page).textContent())!
  expect(printed).toMatch(/^\d{6}-[0-9A-HJKMNP-TV-Z]{4}$/)
  await expect(card(page)).toHaveAccessibleName(/showing its front/)
  await page.getByRole('button', { name: 'Turn the card over' }).click()
  await expect(page.getByRole('button', { name: 'Show the front', pressed: true })).toBeVisible()
  await expect(card(page)).toHaveAccessibleName(/showing its back/)
  // The back: the six answers as six bends, the server's explanation, and what the serial is.
  await expect(card(page).getByRole('heading', { name: /line, bend by bend$/ })).toBeVisible()
  await expect(card(page).getByText('I\u2019d want Jim Simons on my team.')).toBeVisible()
  await expect(card(page).getByText(persona.explanation)).toBeVisible()
  await expect(card(page).getByText('It is not an edition number.')).toBeVisible()
  // From the keyboard: the card takes the focus and Enter turns it back.
  await card(page).focus()
  await page.keyboard.press('Enter')
  await expect(card(page)).toHaveAccessibleName(/showing its front/)
  await expect(page.getByRole('button', { name: 'Turn the card over', pressed: false })).toBeVisible()

  // Saving draws the front in this browser and hands it over as a file: nothing is sent anywhere.
  const sent: string[] = []
  const watch = (request: Request) => {
    const carries = (request.postDataBuffer()?.length ?? 0) > 4096 || /image|multipart|octet/.test(request.headers()['content-type'] ?? '')
    if (request.method() !== 'GET' && carries) sent.push(request.url())
  }
  page.on('request', watch)
  const save = page.getByRole('button', { name: 'Save as image' })
  await save.focus()
  const [file] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')])
  expect(file.suggestedFilename()).toBe(`inkling-${user.username.replace(/[^a-z0-9]+/g, '-')}-${simons.lens.replace(/^The /, '').toLowerCase().replace(/ /g, '-')}.png`)
  const png = readFileSync(await file.path())
  expect(png.subarray(1, 4).toString('latin1')).toBe('PNG')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 1500])
  await expect(page.getByRole('status').filter({ hasText: `Saved as ${file.suggestedFilename()}.` })).toContainText('sent nowhere')
  page.off('request', watch)
  expect(sent).toEqual([])

  // Coming back shows the page at rest: nothing plays a second time, and the card is the same card.
  await page.reload()
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re ${simons.said}`)
  expect(await reveal(page).getAttribute('data-play')).toBeNull()
  await expect(page.locator('.onb-card-gather, .onb-flight')).toHaveCount(0)
  await expect(serial(page)).toHaveText(printed)

  // Changing the investor changes the name, and the change is stored.
  await answers(page).getByRole('link', { name: /Jim Simons/ }).click()
  await expect(page.getByText('6 of 6')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Jim Simons/, pressed: true })).toBeVisible()
  // Every portrait on the question carries the investor's name and the name of the method.
  const wood = await methodOf(page, 'Cathie Wood')
  await expect(page.getByRole('button', { name: /^Cathie Wood/ })).toContainText(wood.lens)
  await expect(page.getByRole('button', { name: /^Jim Simons/ })).toContainText(simons.lens)
  await choose(page, /^Cathie Wood/)
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re ${wood.said}`)
  // A key at any moment ends whatever is playing: what is left is the finished card.
  await page.keyboard.press('Shift')
  expect(await reveal(page).getAttribute('data-play')).toBeNull()
  await expect(page.locator('.onb-card-gather, .onb-flight')).toHaveCount(0)
  await expect(caption(page)).toContainText('Cathie Wood')
  await expect(caption(page)).toContainText(wood.lens)
  await expect(card(page).locator('[data-part="name"]')).toHaveText(`${wood.lens.replace(/^The /, '')}.`)
  // Another answer is another card: the four characters change with it.
  await expect(serial(page)).not.toHaveText(printed)
  await expect(serial(page)).toHaveText(/^\d{6}-[0-9A-HJKMNP-TV-Z]{4}$/)
  await page.goto('/onboarding')
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re ${wood.said}`)
  expect(await reveal(page).getAttribute('data-play')).toBeNull()

  // The server's idea for this profile travels to the home screen in the address.
  const next = (await personaOf(page)).first_idea
  await expect(firstIdea(page).getByText(`\u201c${next}\u201d`)).toBeVisible()
  await Promise.all([
    page.waitForURL((url) => url.pathname === '/home' && url.searchParams.get('idea') === next),
    page.getByRole('link', { name: 'Start with this idea' }).click(),
  ])
})

test('an earlier answer changed before the catalogue has loaded still leads back to the profile', async ({ page }) => {
  await quietUser(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const mine = 'I buy what I understand and hold it for years.'
  for (const answer of [{ experience: 'regular' }, { assets: '10k_100k' }, { goal: 'test' }, { philosophy: mine }, { reaction: 'wait' }, { investor: 'Custom' }]) {
    await apiFromPage(page, 'PUT', '/api/me/profile', answer)
  }
  // The profile arrives first. The catalogue is held back until the reader has already saved a change.
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/investors', async (route) => { await held; await route.continue() })
  await page.goto('/onboarding?step=philosophy')
  const words = page.getByRole('textbox', { name: 'In my own words' })
  await expect(words).toHaveValue(mine)
  await words.fill('I only buy after a fall.')
  const saved = putOf(page, 'philosophy')
  await page.getByRole('button', { name: 'Save my words' }).click()
  expect((await saved).ok()).toBe(true)
  // All six are answered, an approach of their own included, so nothing sends them on to the sixth question.
  await page.waitForTimeout(1500)
  await expect(page).not.toHaveURL(/step=investor/)
  release()
  await expect(question(page)).toHaveText(/, you\u2019re an? /)
  await expect(page).toHaveURL(/step=profile/)
  await expect(page.getByText('\u201cI only buy after a fall.\u201d').first()).toBeVisible()
})

test('neither the questions nor the reveal ever make the page wider than the window', async ({ page }) => {
  test.slow()
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
    await page.context().clearCookies()
    await page.setViewportSize(viewport)
    await quietUser(page, true)
    await expect(page.getByText('1 of 6')).toBeVisible()
    for (const answer of [{ experience: 'regular' }, { assets: '10k_100k' }, { goal: 'test' }, { philosophy: 'Find patterns in data.' }, { reaction: 'wait' }]) {
      await apiFromPage(page, 'PUT', '/api/me/profile', answer)
    }
    await page.goto('/onboarding')
    await expect(page.getByText('6 of 6')).toBeVisible()
    // From here on, every frame is measured: the last question, the inking, the flight and the card.
    await page.evaluate(() => {
      const seen = window as unknown as { widest: number }
      seen.widest = -Infinity
      const measure = () => {
        seen.widest = Math.max(seen.widest, document.documentElement.scrollWidth - window.innerWidth)
        requestAnimationFrame(measure)
      }
      requestAnimationFrame(measure)
    })
    await choose(page, /^Jim Simons/)
    await expect(card(page)).toBeVisible()
    await settled(page)
    // The card turned over is still inside the page.
    await page.getByRole('button', { name: 'Turn the card over' }).click()
    await expect(card(page)).toHaveAccessibleName(/showing its back/)
    await expect.poll(() => page.evaluate(() => (window as unknown as { widest: number }).widest), { message: `${viewport.width}\u00d7${viewport.height}` }).toBeGreaterThan(-Infinity)
    expect(await page.evaluate(() => (window as unknown as { widest: number }).widest), `${viewport.width}\u00d7${viewport.height}`).toBeLessThanOrEqual(0)
  }
})

test('questions can be skipped one at a time, or all at once', async ({ page }) => {
  await quietUser(page)
  await page.goto('/onboarding')
  await expect(page.getByText('1 of 6')).toBeVisible()
  await page.getByRole('link', { name: 'Skip this question' }).click()
  await expect(page.getByText('2 of 6')).toBeVisible()
  await choose(page, 'Prefer not to say')
  await expect(page.getByText('3 of 6')).toBeVisible()
  await page.getByRole('link', { name: 'Back' }).click()
  await expect(page.getByRole('button', { name: 'Prefer not to say', pressed: true })).toBeVisible()

  await page.getByRole('link', { name: 'Skip for now' }).click()
  await expect(page).toHaveURL(/\/home$/)

  // Coming back starts at the first question still open.
  await page.goto('/onboarding')
  await expect(page.getByText('1 of 6')).toBeVisible()
  await expect(soFar(page).getByRole('link', { name: /keep to myself/ })).toBeVisible()
})

test('an approach of one\u2019s own is kept in the reader\u2019s words, and without motion the profile opens at rest', async ({ page }) => {
  const user = await quietUser(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const mine = 'I buy what I understand and hold it for years.'
  const profile = async () => (await apiFromPage<{ profile: Record<string, unknown> }>(page, 'GET', '/api/me/home')).profile

  // With nothing answered there is no profile to show, only the way in.
  await page.goto('/onboarding?step=profile')
  await expect(question(page)).toHaveText(`No profile yet, ${user.username}`)
  await page.getByRole('link', { name: 'Start the questions' }).click()
  await expect(page.getByText('1 of 6')).toBeVisible()

  // Without motion the scene opens on its last frame, with the answers ready.
  await page.goto('/onboarding?step=reaction')
  await expect(page.getByText('Down 15%', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Play again' })).toHaveCount(0)
  await choose(page, 'Buy more.')

  await expect(page.getByText('6 of 6')).toBeVisible()
  await page.getByRole('button', { name: /^My own approach/ }).click()
  const approach = page.getByRole('textbox', { name: 'My own approach' })
  await approach.fill('x'.repeat(480))
  await expect(page.getByText('480 of 500 characters.')).toBeVisible()
  await approach.fill(`  ${mine}  `)
  let saved = putOf(page, 'investor')
  await page.getByRole('button', { name: 'Use my own approach' }).click()
  expect((await saved).ok()).toBe(true)

  // First arrival, without motion: the finished card at once, with no line in flight and no dots gathering.
  const own = await methodOf(page, 'Custom')
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re ${own.said}`)
  expect(await reveal(page).getAttribute('data-play')).toBeNull()
  await expect(page.locator('.onb-card-gather, .onb-flight')).toHaveCount(0)
  await expect(card(page).locator('[data-part="name"]')).toHaveText(`${own.lens.replace(/^The /, '')}.`)
  await expect(card(page).getByRole('img', { name: /an emblem drawn from your name and answers/ })).toBeVisible()
  await expect(serial(page)).toHaveText(/^\d{6}-[0-9A-HJKMNP-TV-Z]{4}$/)
  await expect(caption(page)).toContainText('Your own approach')
  await expect(caption(page)).toContainText(own.lens)
  await expect(page.getByText(`\u201c${mine}\u201d`).first()).toBeVisible()
  await expect(page.getByText('This is drawn from 3 of 6 answers.')).toBeVisible()
  const persona = await personaOf(page)
  expect(persona.investor).toBe('Custom')
  await expect(how(page)).toContainText(persona.risk_label)
  await expect(firstIdea(page).getByText(`\u201c${persona.first_idea}\u201d`)).toBeVisible()
  expect(await profile()).toMatchObject({ reaction: 'buy', investor: 'Custom', philosophy: mine })

  // Question four now holds their sentence and lets them change it.
  await page.goto('/onboarding?step=philosophy')
  const words = page.getByRole('textbox', { name: 'In my own words' })
  await expect(words).toHaveValue(mine)
  const changed = 'I only buy after a fall, and never more than $50 at a time.'
  await words.fill(changed)
  saved = putOf(page, 'philosophy')
  await page.getByRole('button', { name: 'Save my words' }).click()
  expect((await saved).ok()).toBe(true)
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re ${own.said}`)
  await expect(page.getByText(`\u201c${changed}\u201d`).first()).toBeVisible()
  expect(await profile()).toMatchObject({ investor: 'Custom', philosophy: changed })

  // Clearing the choice stores no investor, which the server reads as a neutral review.
  await answers(page).getByRole('link', { name: /my own approach/ }).click()
  await expect(page.getByText('6 of 6')).toBeVisible()
  saved = putOf(page, 'investor')
  await page.getByRole('button', { name: 'Clear my choice' }).click()
  expect((await saved).ok()).toBe(true)
  await expect(page.getByRole('button', { name: 'Clear my choice' })).toHaveCount(0)
  expect((await profile()).investor).toBeNull()

  // With no investor the server names no method, so the page names none either.
  await page.getByRole('link', { name: 'See my profile' }).click()
  await expect(question(page)).toHaveText(`${user.username}, this is your line.`)
  expect((await personaOf(page)).investor).toBeNull()
  // The card is complete all the same: the line alone, with no portrait and no caption.
  await expect(caption(page)).toHaveCount(0)
  await expect(card(page).getByRole('img', { name: /an emblem drawn from your name and answers/ })).toBeVisible()
  await expect(serial(page)).toHaveText(/^\d{6}-[0-9A-HJKMNP-TV-Z]{4}$/)
  await expect(page.getByRole('button', { name: 'Save as image' })).toBeEnabled()
  await expect(page.getByText('No investor is chosen, so Inkling reviews your ideas without one method in mind.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Choose an investor' })).toBeVisible()
})

test('an answer that could not be saved is kept and can be saved again', async ({ page }) => {
  await quietUser(page)
  await page.goto('/onboarding')
  await expect(page.getByText('1 of 6')).toBeVisible()

  await page.route('**/api/me/profile', (route) => route.abort())
  await page.getByRole('button', { name: 'Just getting started.' }).click()
  await expect(page.getByText('2 of 6')).toBeVisible()
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('One answer was not saved.')
  await expect(alert).toContainText('The server could not be reached.')
  await expect(soFar(page).getByRole('link', { name: /am just getting started/ })).toBeVisible()

  await page.unroute('**/api/me/profile')
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/me/profile') && r.request().method() === 'PUT')
  await page.getByRole('button', { name: 'Save again' }).click()
  expect((await saved).ok()).toBe(true)
  await expect(alert).toHaveCount(0)

  await page.goto('/onboarding')
  await expect(page.getByText('2 of 6')).toBeVisible()
  await expect(soFar(page).getByRole('link', { name: /am just getting started/ })).toBeVisible()

  // A value the server refuses is not kept: its message appears on the question where it was given.
  await page.goto('/onboarding?step=investor')
  await page.route('**/api/me/profile', (route) => route.fulfill({
    status: 422,
    contentType: 'application/json',
    body: JSON.stringify({ detail: [{ loc: ['body', 'investor'], msg: 'Value error, Unknown investor' }] }),
  }))
  await page.getByRole('button', { name: /^Ray Dalio/ }).click()
  await expect(alert).toContainText('That answer was not accepted')
  await expect(alert).toContainText('Unknown investor')
  await expect(page.getByText('6 of 6')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Ray Dalio/, pressed: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save again' })).toHaveCount(0)
})
