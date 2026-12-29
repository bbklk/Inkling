import { expect, test, type Page } from '@playwright/test'
import { apiFromPage, signUp } from './helpers'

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

test('six answers survive a reload and become a persona that follows the chosen investor', async ({ page }) => {
  const user = await signUp(page)
  await page.goto('/onboarding')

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

  // The reveal.
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re a Pattern Hunter.`)
  await expect(page.getByText('Because you would want Jim Simons on your team.')).toBeVisible()
  await expect(page.getByText('Steady', { exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: /an emblem drawn from your name and answers/ })).toBeVisible()
  await expect(page.getByText('not price data')).toBeVisible()

  const idea = 'Buy ETH when RSI crosses back above 30.'
  await expect(page.getByText(`\u201c${idea}\u201d`)).toBeVisible()
  const start = page.getByRole('link', { name: 'Start with this idea' })
  const href = (await start.getAttribute('href'))!
  expect(href).toBe(`/home?idea=${encodeURIComponent(idea)}`)
  expect(new URL(href, 'http://localhost').searchParams.get('idea')).toBe(idea)
  await expect(page.getByRole('link', { name: 'Write my own' })).toHaveAttribute('href', '/home')

  const stored = await apiFromPage<{ profile: Record<string, unknown> }>(page, 'GET', '/api/me/home')
  expect(stored.profile).toMatchObject({
    experience: 'regular', assets: '10k_100k', goal: 'test', philosophy: 'Find patterns in data.', reaction: 'wait', investor: 'Jim Simons',
  })
  // The server's own description of this lens, from its public catalogue.
  await expect(page.getByText(/Inkling will ask:/)).toBeVisible()

  // Changing the investor changes the persona, and the change is stored.
  await answers(page).getByRole('link', { name: /Jim Simons/ }).click()
  await expect(page.getByText('6 of 6')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Jim Simons/, pressed: true })).toBeVisible()
  await choose(page, /^Cathie Wood/)
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re a Futurist.`)
  await page.goto('/onboarding')
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re a Futurist.`)

  // The idea travels to the home screen in the address.
  const next = 'AI will keep growing. Buy $50 of QQQ after a 2% pullback.'
  await Promise.all([
    page.waitForURL((url) => url.pathname === '/home' && url.searchParams.get('idea') === next),
    page.getByRole('link', { name: 'Start with this idea' }).click(),
  ])
})

test('questions can be skipped one at a time, or all at once', async ({ page }) => {
  await signUp(page)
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

test('an approach of one\u2019s own is kept in the reader\u2019s words and gives the Independent', async ({ page }) => {
  const user = await signUp(page)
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

  await expect(question(page)).toHaveText(`${user.username}, you\u2019re an Independent.`)
  await expect(page.getByText('Because you go by your own approach.')).toBeVisible()
  await expect(page.getByText(`\u201c${mine}\u201d`).first()).toBeVisible()
  await expect(page.getByText('This is drawn from 3 of 6 answers.')).toBeVisible()
  await expect(page.getByText('Bold', { exact: true })).toBeVisible()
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
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re an Independent.`)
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

  await page.getByRole('link', { name: 'See my profile' }).click()
  await expect(question(page)).toHaveText(`${user.username}, you\u2019re an Independent.`)
  await expect(page.getByText('Because you described your approach in your own words.')).toBeVisible()
})

test('an answer that could not be saved is kept and can be saved again', async ({ page }) => {
  await signUp(page)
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
