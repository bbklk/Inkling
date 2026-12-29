import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiFromPage, newUser, signUp } from './helpers'

const rand = () => Math.random().toString(36).slice(2, 8)
const rid = () => `e2e-${rand()}${rand()}`

interface Question { field: string; options: string[] }
interface Idea { idea_id: string; question: Question | null }
interface Made { strategy_id: string; version: number }
interface Posted { id: string; title: string; version: number; creator: string }
interface HomeView { strategies: { strategy_id: string }[]; portfolio: { positions: unknown[]; fills: unknown[]; orders: unknown[] } }
interface Wall { posts: { id: string; demo: boolean }[]; following: { post_id: string; strategy_id: string }[] }
interface Fees { followers: number; aum: string; entries: { post_id: string; follower: string; amount: string }[] }

/** Each person gets a browser context of their own, so nothing is shared but the server. */
async function person(browser: Browser, prefix: 'alex' | 'sam') {
  const context = await browser.newContext()
  const page = await context.newPage()
  const user = await signUp(page, newUser(prefix))
  return { context, page, user }
}

/** An idea taken through its questions to a first strategy with a 30-day replay, all through the API. */
async function replayedStrategy(page: Page): Promise<Made> {
  let idea = await apiFromPage<Idea>(page, 'POST', '/api/ideas', { text: 'If ETH drops 3% today, buy $100 of it.', request_id: rid() })
  for (let i = 0; idea.question && i < 8; i++) {
    idea = await apiFromPage<Idea>(page, 'POST', `/api/ideas/${idea.idea_id}/answers`, { request_id: rid(), field: idea.question.field, answer: idea.question.options[0] })
  }
  const made = await apiFromPage<{ strategies: Made[] }>(page, 'POST', `/api/ideas/${idea.idea_id}/strategies`, { request_id: rid() })
  const strategy = made.strategies[0]!
  await apiFromPage(page, 'POST', `/api/strategies/${strategy.strategy_id}/backtest`, { request_id: rid(), strategy_id: strategy.strategy_id, version: strategy.version })
  return strategy
}

test('Alex publishes, Sam follows and remixes, and each keeps their own records', async ({ browser }) => {
  test.setTimeout(180_000)
  const alex = await person(browser, 'alex')
  const sam = await person(browser, 'sam')

  // Alex: a replayed strategy, published.
  const strategy = await replayedStrategy(alex.page)
  const title = `ETH on a dip ${rand()}`
  const post = await apiFromPage<Posted>(alex.page, 'POST', '/api/community/publish', {
    request_id: rid(), strategy_id: strategy.strategy_id, version: strategy.version, title, thesis: 'ETH tends to bounce after a sharp one-day drop.', fee_pct: '1',
  })
  expect(post.id).toBeTruthy()
  expect(post.creator).toBe(alex.user.username)

  // Sam: finds it by typing its title, one key at a time.
  await sam.page.goto('/discover')
  await expect(sam.page.getByRole('heading', { name: 'See what others are trying.' })).toBeVisible()
  const wall = sam.page.getByRole('list', { name: 'Posts' })
  await expect(wall.getByRole('listitem').first()).toBeVisible()
  await expect(wall.getByText('Demo', { exact: true }).first()).toBeVisible()
  await expect(sam.page.getByText('You are not following anyone yet.')).toBeVisible()

  const search = sam.page.getByLabel('Search posts by title, creator or asset')
  await search.pressSequentially(title, { delay: 15 })
  await expect(search).toHaveValue(title)
  await expect(wall.getByRole('listitem')).toHaveCount(1)
  const row = wall.getByRole('link', { name: new RegExp(title) })
  await expect(row).toContainText(`by ${alex.user.username}`)
  await expect(row).toContainText('Buy $100 of ETH if it drops 3%')
  await expect(row).toContainText(/Replay, \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}/)
  await expect(row).toContainText(/Gained \$|Lost \$|Broke even|Never traded/)
  await expect(row).toContainText('Not a trade.')
  await expect(row.getByText('Demo', { exact: true })).toHaveCount(0)

  // The search is in the address, so a reload keeps it.
  await expect(sam.page).toHaveURL(/[?&]q=/)
  await sam.page.reload()
  await expect(sam.page.getByLabel('Search posts by title, creator or asset')).toHaveValue(title)
  await expect(wall.getByRole('listitem')).toHaveCount(1)

  // Sam opens the post.
  await wall.getByRole('link', { name: new RegExp(title) }).click()
  await expect(sam.page).toHaveURL(new RegExp(`/post/${post.id}$`))
  await expect(sam.page.getByRole('heading', { name: title })).toBeVisible()
  await expect(sam.page.getByText('ETH tends to bounce after a sharp one-day drop.')).toBeVisible()
  await expect(sam.page.getByRole('img', { name: /ETH price/ })).toBeVisible()
  await expect(sam.page.getByText('Replay, not a trade.')).toBeVisible()
  await expect(sam.page.getByRole('heading', { name: 'Where the numbers come from' })).toBeVisible()
  await expect(sam.page.getByText('Simulated since posting')).toBeVisible()
  await expect(sam.page.getByText('Testnet records')).toBeVisible()

  // Sam follows with test money: the amount, the rule and the version are all on the page before confirming.
  await sam.page.getByRole('button', { name: 'Follow with test money' }).click()
  const amount = sam.page.getByRole('slider', { name: 'Test money to follow with, in dollars' })
  await expect(amount).toHaveText('$100')
  await amount.focus()
  for (let i = 0; i < 5; i++) await sam.page.keyboard.press('ArrowRight')
  await expect(amount).toHaveText('$150')
  await expect(sam.page.getByText('Buy $150 of ETH if it drops 3%')).toBeVisible()
  await expect(sam.page.getByText(new RegExp(`Version ${post.version}, posted .* UTC by ${alex.user.username}`))).toBeVisible()
  await expect(sam.page.getByText('No money moves between wallets.', { exact: false })).toBeVisible()
  await expect(sam.page.getByText('Nothing runs yet. You replay your copy and confirm it yourself', { exact: false })).toBeVisible()
  await sam.page.getByRole('button', { name: 'Follow with $150 of test money' }).click()

  await expect(sam.page.getByRole('heading', { name: 'You follow this with test money' })).toBeVisible()
  await expect(sam.page.getByText('$150.00 of test money').first()).toBeVisible()
  await expect(sam.page.getByText('A draft. Nothing runs until you replay it and confirm it.')).toBeVisible()
  await expect(sam.page.getByRole('button', { name: 'Follow with test money' })).toHaveCount(0)

  const samWall = await apiFromPage<Wall>(sam.page, 'GET', '/api/discover')
  const follow = samWall.following.find((f) => f.post_id === post.id)
  expect(follow).toBeTruthy()
  await expect(sam.page.getByRole('link', { name: 'Open your copy' })).toHaveAttribute('href', `/strategy/${follow!.strategy_id}`)

  // It is under Following on Discover, and still there after a reload.
  await sam.page.goto('/discover')
  const following = sam.page.getByRole('region', { name: 'Following' })
  await expect(following.getByRole('link', { name: title })).toBeVisible()
  await expect(following).toContainText('you follow with $150.00 of test money')
  await expect(following.getByRole('link', { name: 'Open your copy' })).toHaveAttribute('href', `/strategy/${follow!.strategy_id}`)

  // Sam remixes and lands on a new strategy of his own.
  await sam.page.goto(`/post/${post.id}`)
  await sam.page.getByRole('button', { name: 'Remix', exact: true }).click()
  await expect(sam.page.getByText(`Your draft says it is based on ${alex.user.username}.`, { exact: false })).toBeVisible()
  await sam.page.getByRole('button', { name: /^Remix with \$100 of test money$/ }).click()
  await expect(sam.page).toHaveURL(/\/strategy\/[0-9a-f]+$/)
  const remixId = sam.page.url().split('/').pop()!
  expect(remixId).not.toBe(follow!.strategy_id)
  expect(remixId).not.toBe(strategy.strategy_id)
  const samHome = await apiFromPage<HomeView>(sam.page, 'GET', '/api/me/home')
  const samIds = samHome.strategies.map((s) => s.strategy_id)
  expect(samIds).toContain(remixId)
  expect(samIds).toContain(follow!.strategy_id)

  // Alex's earnings page shows Sam's follow, all of it marked as simulated.
  await alex.page.goto('/earnings')
  await expect(alex.page.getByRole('heading', { name: 'Simulated fees' })).toBeVisible()
  const follows = alex.page.getByRole('region', { name: 'Each follow' })
  await expect(follows).toContainText(sam.user.username)
  await expect(follows).toContainText('$150.00 of test money, at 1% a year')
  await expect(follows.getByRole('link', { name: new RegExp(title) })).toHaveAttribute('href', `/post/${post.id}`)
  await expect(alex.page.getByText('Simulated, not income.', { exact: false })).toBeVisible()
  await expect(alex.page.getByRole('region', { name: 'So far' })).toContainText('from 1 follower')
  const fees = await apiFromPage<Fees>(alex.page, 'GET', '/api/creator/earnings')
  expect(fees.entries).toHaveLength(1)
  expect(fees.entries[0]).toMatchObject({ post_id: post.id, follower: sam.user.username, amount: '150' })

  // Alex sees the numbers of their own post, without follow or remix.
  await alex.page.goto(`/post/${post.id}`)
  await expect(alex.page.getByText('This is your post.', { exact: false })).toBeVisible()
  await expect(alex.page.getByRole('button', { name: 'Follow with test money' })).toHaveCount(0)
  await expect(alex.page.getByRole('button', { name: 'Remix', exact: true })).toHaveCount(0)
  await expect(alex.page.getByText('$150.00 of test money')).toBeVisible()

  // Sam's follow and remix stay out of Alex's private data.
  const alexHome = await apiFromPage<HomeView>(alex.page, 'GET', '/api/me/home')
  const alexIds = alexHome.strategies.map((s) => s.strategy_id)
  expect(alexIds).toContain(strategy.strategy_id)
  expect(alexIds).not.toContain(remixId)
  expect(alexIds).not.toContain(follow!.strategy_id)
  expect(alexHome.portfolio.positions).toHaveLength(0)
  expect(alexHome.portfolio.fills).toHaveLength(0)
  expect(alexHome.portfolio.orders).toHaveLength(0)
  const alexWall = await apiFromPage<Wall>(alex.page, 'GET', '/api/discover')
  expect(alexWall.following).toHaveLength(0)
  const peek = await apiFromPage<{ detail?: string; strategy?: unknown }>(alex.page, 'GET', `/api/strategies/${follow!.strategy_id}`)
  expect(peek.strategy).toBeUndefined()
  const peekRemix = await apiFromPage<{ detail?: string; strategy?: unknown }>(alex.page, 'GET', `/api/strategies/${remixId}`)
  expect(peekRemix.strategy).toBeUndefined()

  await alex.context.close()
  await sam.context.close()
})

test('demo posts are labelled, read-only, and the wall never hides the losers', async ({ page }) => {
  test.setTimeout(120_000)
  await signUp(page, newUser('sam'))
  await page.goto('/discover')
  const wall = page.getByRole('list', { name: 'Posts' })
  await expect(wall.getByRole('listitem').first()).toBeVisible()

  // Only examples: every one of them says Demo.
  await page.getByLabel('Which posts to show').selectOption('demo')
  await expect(page).toHaveURL(/show=demo/)
  const rows = wall.getByRole('listitem')
  await expect(rows.first()).toBeVisible()
  const count = await rows.count()
  expect(count).toBeGreaterThanOrEqual(12)
  await expect(wall.getByText('Demo', { exact: true })).toHaveCount(count)

  // Every example gets its replay, and ordering by result keeps every post on the page.
  await expect(wall.locator('.busy')).toHaveCount(0, { timeout: 90_000 })
  await page.getByLabel('Order', { exact: true }).selectOption('best')
  await expect(rows).toHaveCount(count)
  const summary = (await page.locator('.com-count').textContent()) ?? ''
  const lost = Number(summary.match(/(\d+) lost/)?.[1] ?? 0)
  await expect(rows.filter({ hasText: /Lost \$/ })).toHaveCount(lost)
  expect(Number(summary.match(/(\d+) gained/)?.[1] ?? 0) + lost).toBeLessThanOrEqual(count)
  await expect(page.getByText('Losses stay on the page in every order.', { exact: false })).toBeVisible()

  // Filtering to the losers shows exactly that many, each with its sign.
  if (lost > 0) {
    await page.getByLabel('How the 30-day replay ended').selectOption('lost')
    await expect(rows).toHaveCount(lost)
    await expect(rows.first()).toContainText(/\(\u2212\d+\.\d+%\)/)
  }
  await page.getByRole('button', { name: 'Clear search and filters' }).click()
  await expect(page).not.toHaveURL(/show=|first=|ended=/)

  // An example opens with its replay, says what it is, and offers neither follow nor remix.
  await page.goto('/post/demo-0')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Demo')
  await expect(page.getByText('A read-only example that shows how a post works.', { exact: false })).toBeVisible()
  await expect(page.getByRole('img', { name: /price/ })).toBeVisible()
  await expect(page.getByText('Replay, not a trade.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Follow with test money' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Remix', exact: true })).toHaveCount(0)

  // A link to nothing says so and leads back.
  await page.goto('/post/not-a-post')
  await expect(page.getByText('This post is not here.')).toBeVisible()
  await page.getByRole('link', { name: 'Back to Discover' }).click()
  await expect(page).toHaveURL(/\/discover/)

  // Nothing published and nobody following: the fees page says what to do next.
  await page.goto('/earnings')
  await expect(page.getByText('Nobody follows your posts yet', { exact: false })).toBeVisible()
  await expect(page.getByText('You have not published anything yet.', { exact: false })).toBeVisible()
})
