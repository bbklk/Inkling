import { expect, test, type Browser, type Page } from '@playwright/test'
import { newUser, signUp } from './helpers'

const rand = () => Math.random().toString(36).slice(2, 8)
const rid = () => `e2e-${rand()}${rand()}`

interface Question { field: string; options: string[] }
interface Idea { idea_id: string; question: Question | null }
interface Made { strategy_id: string; version: number }
interface Posted { id: string; title: string; version: number; creator: string; is_owner?: boolean; published?: boolean; strategy_id?: string | null; follower_count?: number; following_amount?: string; remix_count?: number }
interface HomeView { strategies: { strategy_id: string }[]; portfolio: { positions: unknown[]; fills: unknown[]; orders: unknown[] } }
interface Follow { post_id: string; strategy_id: string; amount: string; status?: string }
interface Wall { posts: Posted[]; following: Follow[] }
interface Fees { followers: number; aum: string; daily_fee: string; accrued: string; entries: { post_id: string; follower: string; amount: string; status: string; daily_fee: string; title: string }[] }

/** With INKLING_SHOTS set to a folder, the run also saves a picture of each state it passes through. */
const shots = process.env.INKLING_SHOTS
async function shot(page: Page, name: string, fullPage = true) {
  if (!shots) return
  // A picture is taken of the settled page: the curve has drawn and nothing is still loading.
  await page.waitForTimeout(1600)
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage })
}

interface Answer { status: number; text: string }

/**
 * Calls the API from inside the page, with the page's own cookie and CSRF token. Every write here
 * carries a request id, so a gateway hiccup (502, 503, 504) is safe to send again; any other
 * unexpected status fails the test with what the server said.
 */
async function api<T>(page: Page, method: 'GET' | 'POST', path: string, body?: unknown, expected = 200): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const answer = await page.evaluate(async ({ method, path, body }): Promise<Answer> => {
      const home = await fetch('/api/me/home', { credentials: 'same-origin' })
      if (!home.ok) return { status: home.status, text: await home.text() }
      const token = (await home.json() as { csrf_token: string }).csrf_token
      const response = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, text: await response.text() }
    }, { method, path, body })
    if ([502, 503, 504].includes(answer.status) && attempt < 3) {
      await page.waitForTimeout(1500 * (attempt + 1))
      continue
    }
    expect(answer.status, `${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 300)}`).toBe(expected)
    return JSON.parse(answer.text) as T
  }
}

/** Each person gets a browser context of their own, so nothing is shared but the server. */
async function person(browser: Browser, prefix: 'alex' | 'sam') {
  const context = await browser.newContext()
  const page = await context.newPage()
  const user = await signUp(page, newUser(prefix))
  return { context, page, user }
}

/** An idea taken through its questions to a first strategy with a 30-day replay, all through the API. */
async function replayedStrategy(page: Page): Promise<Made> {
  let idea = await api<Idea>(page, 'POST', '/api/ideas', { text: 'If ETH drops 3% today, buy $100 of it.', request_id: rid() })
  for (let i = 0; idea.question && i < 8; i++) {
    idea = await api<Idea>(page, 'POST', `/api/ideas/${idea.idea_id}/answers`, { request_id: rid(), field: idea.question.field, answer: idea.question.options[0] })
  }
  const made = await api<{ strategies: Made[] }>(page, 'POST', `/api/ideas/${idea.idea_id}/strategies`, { request_id: rid() })
  const strategy = made.strategies[0]!
  await api(page, 'POST', `/api/strategies/${strategy.strategy_id}/backtest`, { request_id: rid(), strategy_id: strategy.strategy_id, version: strategy.version })
  return strategy
}

/** Takes every post a test made off the wall again, whether or not the test reached its own unpublish step. */
async function cleanUp(page: Page, ids: string[]) {
  for (const id of ids) {
    await page.evaluate(async ({ id, request_id }) => {
      const home = await fetch('/api/me/home', { credentials: 'same-origin' })
      if (!home.ok) return
      const token = (await home.json() as { csrf_token: string }).csrf_token
      await fetch(`/api/community/${id}/unpublish`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body: JSON.stringify({ request_id }) })
    }, { id, request_id: rid() }).catch(() => undefined)
  }
}

const wallOf = (page: Page) => page.getByRole('list', { name: 'Posts' })
const SEARCH = 'Search posts by title, creator, asset or theme'

test('Sam follows, changes the amount, stops, follows again and remixes; Alex sees it all and unpublishes', async ({ browser }) => {
  test.setTimeout(300_000)
  const alex = await person(browser, 'alex')
  const sam = await person(browser, 'sam')
  const made: string[] = []

  try {
    // Alex: a replayed strategy, published.
    const strategy = await replayedStrategy(alex.page)
    const title = `ETH on a dip ${rand()}`
    const post = await api<Posted>(alex.page, 'POST', '/api/community/publish', {
      request_id: rid(), strategy_id: strategy.strategy_id, version: strategy.version, title, thesis: 'ETH tends to bounce after a sharp one-day drop.', fee_pct: '1',
    })
    made.push(post.id)
    expect(post.creator).toBe(alex.user.username)
    expect(post.is_owner).toBe(true)

    // Sam: finds it by typing its title, one key at a time.
    await sam.page.goto('/discover')
    await expect(sam.page.getByRole('heading', { name: 'See what others are trying.' })).toBeVisible()
    const wall = wallOf(sam.page)
    await expect(wall.getByRole('listitem').first()).toBeVisible()
    await expect(wall.getByText('Demo', { exact: true }).first()).toBeVisible()
    await expect(sam.page.getByText('You are not following anyone yet.')).toBeVisible()
    await shot(sam.page, '01-discover-desktop')
    await shot(sam.page, '01-discover-fold-desktop', false)

    const search = sam.page.getByLabel(SEARCH)
    await search.pressSequentially(title, { delay: 15 })
    await expect(search).toHaveValue(title)
    await expect(wall.getByRole('listitem')).toHaveCount(1)
    const row = wall.getByRole('listitem').filter({ hasText: title })
    // The row is the rule as a sentence, its author, the server's replay summary and what can be done with it.
    await expect(row.getByRole('link', { name: new RegExp(title) })).toContainText('Buy $100 of ETH if it drops 3%')
    await expect(row).toContainText(`by ${alex.user.username}`)
    await expect(row).toContainText('Crypto')
    await expect(row).toContainText('No followers yet')
    await expect(row).toContainText(/Replay, \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}/)
    await expect(row).toContainText(/(Gained \$[\d.,]+|Lost \$[\d.,]+|Broke even) on the \$100 this rule uses|Never traded in these days/)
    await expect(row).toContainText('Not a trade.')
    await expect(row.getByText('Demo', { exact: true })).toHaveCount(0)
    await expect(row.getByRole('link', { name: 'Remix' })).toBeVisible()
    await shot(sam.page, '05-discover-search-desktop')

    // The search is in the address, so a reload keeps it.
    await expect(sam.page).toHaveURL(/[?&]q=/)
    await sam.page.reload()
    await expect(sam.page.getByLabel(SEARCH)).toHaveValue(title)
    await expect(wall.getByRole('listitem')).toHaveCount(1)

    // Following starts from the wall and is agreed on the post, where the rule, the version and the fee are in view.
    await row.getByRole('link', { name: 'Follow with test money' }).click()
    // The request to open the terms is used once and leaves the address, so a reload does not reopen them.
    await expect(sam.page).toHaveURL(new RegExp(`/post/${post.id}$`))
    await expect(sam.page.getByRole('heading', { name: 'Follow with test money' })).toBeVisible()
    await expect(sam.page.getByRole('heading', { name: title })).toBeVisible()
    await expect(sam.page.getByText('ETH tends to bounce after a sharp one-day drop.')).toBeVisible()
    await expect(sam.page.getByRole('img', { name: /ETH price/ })).toBeVisible()
    await expect(sam.page.getByText('Replay, not a trade.')).toBeVisible()
    const sources = sam.page.getByRole('region', { name: 'Where the numbers come from' })
    await expect(sources).toContainText(/% of the \$100 this rule uses/)
    await expect(sources).toContainText(/% of the \$10,000 test account/)
    await expect(sources.getByText('Simulated since posting')).toBeVisible()
    await expect(sources.getByText('Testnet records')).toBeVisible()

    const amount = sam.page.getByRole('slider', { name: 'Test money to follow with, in dollars' })
    await expect(amount).toHaveText('$100')
    await amount.focus()
    for (let i = 0; i < 5; i++) await sam.page.keyboard.press('ArrowRight')
    await expect(amount).toHaveText('$150')
    await expect(sam.page.getByText('Buy $150 of ETH if it drops 3%')).toBeVisible()
    await expect(sam.page.getByText(new RegExp(`Version ${post.version}, posted .* UTC by ${alex.user.username}`))).toBeVisible()
    await expect(sam.page.getByText('Illustrative: nothing is charged and no wallet moves.')).toBeVisible()
    await expect(sam.page.getByText('Nothing runs yet. You replay your copy and confirm it yourself', { exact: false })).toBeVisible()
    await shot(sam.page, '07-post-follow-panel-desktop')
    await sam.page.getByRole('button', { name: 'Follow with $150 of test money' }).click()

    const receipt = sam.page.getByRole('region', { name: 'You follow this with test money' })
    await expect(receipt).toBeVisible()
    await expect(receipt).toContainText('$150.00 of test money')
    await expect(receipt).toContainText('A private draft. Nothing runs until you replay it and confirm it.')
    // The mark is stamped once, because the server has just confirmed a commitment of test money.
    await expect(receipt.locator('.com-stamp.m-stamp')).toHaveCount(1)
    await expect(sam.page.getByRole('button', { name: 'Follow with test money' })).toHaveCount(0)
    await shot(sam.page, '08-post-following-desktop')

    let samWall = await api<Wall>(sam.page, 'GET', '/api/discover')
    const first = samWall.following.find((f) => f.post_id === post.id)!
    expect(first).toMatchObject({ amount: '150', status: 'FOLLOWING' })
    await expect(receipt.getByRole('link', { name: 'Open your copy' })).toHaveAttribute('href', `/strategy/${first.strategy_id}`)
    // The post now counts its follower for everyone.
    await expect(sam.page.getByRole('region', { name: 'Fee and followers' })).toContainText('1 follower with $150.00 of test money')

    // After a reload the follow is still there, and nothing is stamped again.
    await sam.page.reload()
    await expect(receipt).toContainText('$150.00 of test money')
    await expect(receipt.locator('.com-stamp')).toHaveCount(1)
    await expect(receipt.locator('.m-stamp')).toHaveCount(0)

    // Changing the amount is a leave and a new follow in one step, and the page says so first.
    await receipt.getByRole('button', { name: 'Change the amount' }).click()
    const changing = receipt.getByRole('group', { name: 'Change the amount' })
    const next = changing.getByRole('slider', { name: 'New amount of test money, in dollars' })
    await expect(next).toHaveText('$150')
    await expect(changing.getByRole('button', { name: 'Slide to a different amount' })).toBeDisabled()
    await next.focus()
    for (let i = 0; i < 5; i++) await sam.page.keyboard.press('ArrowRight')
    await expect(next).toHaveText('$200')
    await expect(changing).toContainText('This stops your follow of $150.00 and starts a new one of $200, in one step.')
    await expect(changing).toContainText('The copy you have now stays in your strategies, unchanged and on its own.')
    await shot(sam.page, '17-post-change-amount-desktop')
    await changing.getByRole('button', { name: 'Change to $200 of test money' }).click()
    await expect(receipt).toContainText('$200.00 of test money')
    await expect(changing).toHaveCount(0)
    await expect(receipt.locator('.com-stamp.m-stamp')).toHaveCount(1)

    samWall = await api<Wall>(sam.page, 'GET', '/api/discover')
    const second = samWall.following.find((f) => f.post_id === post.id)!
    expect(second).toMatchObject({ amount: '200', status: 'FOLLOWING' })
    expect(second.strategy_id).not.toBe(first.strategy_id)
    expect(samWall.following.filter((f) => f.post_id === post.id)).toHaveLength(1)
    await expect(sam.page.getByRole('region', { name: 'Fee and followers' })).toContainText('1 follower with $200.00 of test money')

    // Stopping says what it does before the button, then leaves a record of when it happened.
    await receipt.getByRole('button', { name: 'Stop following' }).click()
    const stopping = receipt.getByRole('group', { name: 'Stop following' })
    await expect(stopping).toContainText('The simulated fee on your $200.00 of test money stops counting from that moment.')
    await expect(stopping).toContainText('Your private copy stays in your strategies exactly as it is.')
    await shot(sam.page, '18-post-stop-following-desktop')
    await stopping.getByRole('button', { name: 'Stop following' }).click()
    const stoppedRecord = sam.page.getByRole('region', { name: 'You stopped following' })
    await expect(stoppedRecord).toBeVisible()
    await expect(stoppedRecord).toContainText('$200.00 of test money')
    await expect(stoppedRecord).toContainText('No longer counting. Nothing was ever charged.')
    await expect(receipt).toHaveCount(0)
    await shot(sam.page, '19-post-stopped-desktop')
    samWall = await api<Wall>(sam.page, 'GET', '/api/discover')
    expect(samWall.following).toHaveLength(0)
    expect(samWall.posts.find((p) => p.id === post.id)).toMatchObject({ follower_count: 0, following_amount: '0.00' })

    // Following again makes a new follow. With reduced motion its mark is simply there.
    await sam.page.emulateMedia({ reducedMotion: 'reduce' })
    await sam.page.getByRole('button', { name: 'Follow again with test money' }).click()
    await sam.page.getByRole('button', { name: 'Follow with $100 of test money' }).click()
    await expect(receipt).toContainText('$100.00 of test money')
    await expect(receipt.locator('.com-stamp')).toBeVisible()
    expect(await receipt.locator('.com-stamp').evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
    await expect(stoppedRecord).toHaveCount(0)
    await sam.page.emulateMedia({ reducedMotion: 'no-preference' })
    samWall = await api<Wall>(sam.page, 'GET', '/api/discover')
    const third = samWall.following.find((f) => f.post_id === post.id)!
    expect(third).toMatchObject({ amount: '100', status: 'FOLLOWING' })

    // Sam remixes and lands on a new strategy of his own.
    await sam.page.getByRole('button', { name: 'Remix', exact: true }).click()
    await expect(sam.page.getByText(`Your draft says it is based on ${alex.user.username}.`, { exact: false })).toBeVisible()
    await expect(sam.page.getByText('A remix does not follow the post and counts no simulated fee.', { exact: false })).toBeVisible()
    await shot(sam.page, '09-post-remix-panel-desktop')
    await sam.page.getByRole('button', { name: /^Remix with \$100 of test money$/ }).click()
    await expect(sam.page).toHaveURL(/\/strategy\/[0-9a-f]+$/)
    const remixId = sam.page.url().split('/').pop()!
    const copies = [first.strategy_id, second.strategy_id, third.strategy_id]
    expect(copies).not.toContain(remixId)
    expect(remixId).not.toBe(strategy.strategy_id)
    // Every copy is still Sam's: stopping a follow or changing its amount removed none of them.
    const samHome = await api<HomeView>(sam.page, 'GET', '/api/me/home')
    const samIds = samHome.strategies.map((s) => s.strategy_id)
    for (const id of [...copies, remixId]) expect(samIds).toContain(id)

    // It is under Following on Discover, and the wall row says so too.
    await sam.page.goto('/discover')
    const following = sam.page.getByRole('region', { name: 'Following' })
    await expect(following.getByRole('link', { name: title })).toBeVisible()
    await expect(following).toContainText('You follow with $100.00 of test money')
    await expect(following.getByRole('link', { name: 'Open your copy' })).toHaveAttribute('href', `/strategy/${third.strategy_id}`)
    await sam.page.getByLabel(SEARCH).fill(title)
    const samRow = wallOf(sam.page).getByRole('listitem').filter({ hasText: title })
    await expect(samRow).toContainText('You follow this with $100.00 of test money')
    await expect(samRow).toContainText('1 follower with $100.00 of test money')
    await expect(samRow).toContainText('1 remix')
    await shot(sam.page, '10-discover-following-desktop')

    // Alex sees their own post with the server's counts, and without follow or remix.
    await alex.page.goto(`/post/${post.id}`)
    const own = alex.page.getByRole('region', { name: 'This is your post' })
    await expect(own).toContainText('1 follower with $100.00 of test money')
    await expect(own).toContainText('1 remix')
    await expect(alex.page.getByRole('button', { name: 'Follow with test money' })).toHaveCount(0)
    await expect(alex.page.getByRole('button', { name: 'Remix', exact: true })).toHaveCount(0)
    await expect(own.getByRole('link', { name: 'Open the strategy' })).toHaveAttribute('href', `/strategy/${strategy.strategy_id}`)
    await shot(alex.page, '16-post-own-desktop')

    // Alex's fees page shows each of Sam's follows with the server's own figures, all of it marked as simulated.
    const fees = await api<Fees>(alex.page, 'GET', '/api/creator/earnings')
    expect(fees.entries).toHaveLength(3)
    expect(fees.entries.map((e) => `${e.amount} ${e.status}`).sort()).toEqual(['100 FOLLOWING', '150 STOPPED', '200 STOPPED'])
    expect(fees.entries.every((e) => e.post_id === post.id && e.follower === sam.user.username && e.title === title)).toBe(true)
    expect(fees).toMatchObject({ followers: 1, aum: '100.00', daily_fee: '0.00273973' })
    await alex.page.goto('/earnings')
    await expect(alex.page.getByRole('heading', { name: 'Simulated fees' })).toBeVisible()
    const soFar = alex.page.getByRole('region', { name: 'So far' })
    await expect(soFar).toContainText('$100.00 of test money follows your posts, from 1 follower.')
    await expect(soFar).toContainText('that counts $0.0027 a day for you')
    await expect(soFar).toContainText('Simulated, not income.')
    await expect(soFar).toContainText('Profit share: none. No profit sharing is collected.')
    const follows = alex.page.getByRole('region', { name: 'Each follow' })
    await expect(follows.getByRole('listitem')).toHaveCount(3)
    const live = follows.getByRole('listitem').filter({ hasText: '$100.00 of test money' })
    await expect(live).toContainText(sam.user.username)
    await expect(live).toContainText('at 1% a year')
    await expect(live).toContainText('Following')
    await expect(live).toContainText('$0.0027 a day while it lasts')
    await expect(live.getByRole('link', { name: new RegExp(title) })).toHaveAttribute('href', `/post/${post.id}`)
    const ended = follows.getByRole('listitem').filter({ hasText: '$200.00 of test money' })
    await expect(ended).toContainText('Stopped')
    await expect(ended).toContainText('no longer counting')
    const mine = alex.page.getByRole('region', { name: 'Your posts on Discover' })
    await expect(mine.getByRole('link', { name: new RegExp(title) })).toContainText('1 follower with $100.00 of test money')
    await shot(alex.page, '15-earnings-desktop')

    // Sam's follows and remix stay out of Alex's private data.
    const alexHome = await api<HomeView>(alex.page, 'GET', '/api/me/home')
    const alexIds = alexHome.strategies.map((s) => s.strategy_id)
    expect(alexIds).toContain(strategy.strategy_id)
    for (const id of [...copies, remixId]) expect(alexIds).not.toContain(id)
    expect(alexHome.portfolio.positions).toHaveLength(0)
    expect(alexHome.portfolio.fills).toHaveLength(0)
    expect(alexHome.portfolio.orders).toHaveLength(0)
    expect((await api<Wall>(alex.page, 'GET', '/api/discover')).following).toHaveLength(0)
    await api(alex.page, 'GET', `/api/strategies/${third.strategy_id}`, undefined, 404)
    await api(alex.page, 'GET', `/api/strategies/${remixId}`, undefined, 404)

    // Unpublishing says what it does and does not do, then does exactly that.
    await alex.page.goto(`/post/${post.id}`)
    await own.getByRole('button', { name: 'Unpublish' }).click()
    const asking = own.getByRole('group', { name: 'Unpublish' })
    await expect(asking).toContainText('Takes the post off Discover and closes its link for everyone, including you.')
    await expect(asking).toContainText('It does not end their follows. 1 follower with $100.00 of test money')
    await expect(asking).toContainText('Your simulated fees page still lists every follow of this post')
    await expect(asking).toContainText('There is none. Publishing the strategy again makes a new post')
    await shot(alex.page, '24-post-unpublish-ask-desktop')
    await asking.getByRole('button', { name: 'Unpublish' }).click()
    const gone = alex.page.getByRole('region', { name: 'Unpublished' })
    await expect(gone).toBeVisible()
    await expect(gone).toContainText('No longer listed.')
    await expect(gone).toContainText('1 follower with $100.00 of test money. Their simulated fee keeps counting')
    await shot(alex.page, '25-post-unpublished-desktop')
    await alex.page.reload()
    await expect(alex.page.getByText('This post is not here.')).toBeVisible()
    await shot(alex.page, '13-post-missing-desktop')
    const alexWall = await api<Wall>(alex.page, 'GET', '/api/discover')
    expect(alexWall.posts.find((p) => p.id === post.id)).toBeUndefined()

    // For Sam the post is off the wall, the follow is still his to stop, and the page says both.
    await sam.page.goto(`/discover?q=${encodeURIComponent(title)}`)
    await expect(sam.page.getByText('No post fits that.', { exact: false })).toBeVisible()
    await expect(following.getByRole('link', { name: title })).toBeVisible()
    await expect(following).toContainText('This post is not on the wall now.')
    await shot(sam.page, '26-discover-following-unpublished-desktop')
    await sam.page.goto(`/post/${post.id}`)
    await expect(sam.page.getByText('This post is no longer public.')).toBeVisible()
    await expect(sam.page.getByRole('region', { name: 'You still follow this with test money' })).toContainText('$100.00 of test money')
    await shot(sam.page, '27-post-unpublished-follower-desktop')
    await sam.page.goto('/discover')
    await following.getByRole('button', { name: 'Stop following' }).click()
    await following.getByRole('group', { name: 'Stop following' }).getByRole('button', { name: 'Stop following' }).click()
    await expect(following.getByRole('status')).toContainText(`\u201C${title}\u201D`)
    await expect(following.getByRole('status')).toContainText('Its simulated fee on your $100.00 no longer counts.')
    await expect(following.getByRole('link', { name: title })).toHaveCount(0)
    await shot(sam.page, '28-discover-stopped-desktop')
    expect((await api<Wall>(sam.page, 'GET', '/api/discover')).following).toHaveLength(0)
    // Sam's copies outlive both the stop and the unpublish.
    const samAfter = (await api<HomeView>(sam.page, 'GET', '/api/me/home')).strategies.map((s) => s.strategy_id)
    for (const id of [...copies, remixId]) expect(samAfter).toContain(id)

    // What was counted stays on Alex's fees page, with nothing still counting and no public post left.
    await alex.page.goto('/earnings')
    await expect(soFar).toContainText('Nobody follows your posts right now')
    await expect(follows.getByRole('listitem')).toHaveCount(3)
    await expect(follows.getByText('Following', { exact: true })).toHaveCount(0)
    await expect(follows.getByRole('listitem').first()).toContainText('which you unpublished')
    await expect(follows.getByRole('link')).toHaveCount(0)
    await expect(mine).toContainText('None of your posts is on Discover now.')
    await shot(alex.page, '29-earnings-after-unpublish-desktop')
  } finally {
    await cleanUp(alex.page, made)
    await alex.context.close()
    await sam.context.close()
  }
})

test('Alex publishes from the strategy page once, however often the button is pressed, and can take it down again', async ({ page }) => {
  test.setTimeout(180_000)
  await signUp(page, newUser('alex'))
  const strategy = await replayedStrategy(page)
  const title = `ETH dip, tested ${rand()}`
  const made: string[] = []

  try {
    await page.goto(`/strategy/${strategy.strategy_id}`)
    const panel = page.getByRole('region', { name: 'Publish' })
    await panel.scrollIntoViewIfNeeded()
    await expect(panel.getByLabel('Title')).toHaveValue('ETH on a 3% dip')
    await panel.getByLabel('Title').fill(title)
    await panel.getByLabel('Your view, in one sentence').fill('A sharp one-day drop in ETH tends to be bought back.')
    await expect(panel).toContainText('It is illustrative and never charged.')
    await shot(page, '22-publish-ready-desktop')
    // Two quick presses are one attempt: they share a request id, so the server makes one post.
    await panel.getByRole('button', { name: 'Publish' }).dblclick()
    await expect(panel.getByText('Published.')).toBeVisible()
    await expect(panel).toContainText('No followers yet')
    await shot(page, '23-publish-published-desktop')

    const wall = await api<Wall>(page, 'GET', '/api/discover')
    const posts = wall.posts.filter((p) => p.title === title)
    expect(posts).toHaveLength(1)
    const post = posts[0]!
    made.push(post.id)
    expect(post).toMatchObject({ is_owner: true, strategy_id: strategy.strategy_id, version: strategy.version, published: true })

    // A reload finds the post again through the server's link to the strategy, so the form is not offered twice.
    await page.reload()
    await expect(panel.getByText('Published.')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Publish' })).toHaveCount(0)

    // The owner takes it down from the post, and the strategy page offers to publish again as a new post.
    await panel.getByRole('link', { name: 'Open the post' }).click()
    await expect(page).toHaveURL(new RegExp(`/post/${post.id}$`))
    const own = page.getByRole('region', { name: 'This is your post' })
    await expect(own).toContainText('No followers yet')
    await own.getByRole('button', { name: 'Unpublish' }).click()
    await expect(own.getByRole('group', { name: 'Unpublish' })).toContainText('Nobody follows it now, so no simulated fee is counting.')
    await own.getByRole('group', { name: 'Unpublish' }).getByRole('button', { name: 'Unpublish' }).click()
    const gone = page.getByRole('region', { name: 'Unpublished' })
    await expect(gone).toContainText('None, so no simulated fee is counting.')
    await gone.getByRole('link', { name: 'Open the strategy' }).click()
    await expect(page).toHaveURL(new RegExp(`/strategy/${strategy.strategy_id}$`))
    await expect(panel.getByRole('button', { name: 'Publish' })).toBeVisible()
    expect((await api<Wall>(page, 'GET', '/api/discover')).posts.find((p) => p.id === post.id)).toBeUndefined()
  } finally {
    await cleanUp(page, made)
  }
})

test('demo posts are labelled and read-only, the wall filters by the server\u2019s theme and never hides the losers', async ({ page }) => {
  test.setTimeout(120_000)
  await signUp(page, newUser('sam'))
  await page.goto('/discover')
  const wall = wallOf(page)
  await expect(wall.getByRole('listitem').first()).toBeVisible()

  // Only examples: every one of them says Demo, and each has its replay or the server's reason for having none.
  await page.getByLabel('Which posts to show').selectOption('demo')
  await expect(page).toHaveURL(/show=demo/)
  const rows = wall.getByRole('listitem')
  await expect(rows.first()).toBeVisible()
  const count = await rows.count()
  expect(count).toBeGreaterThanOrEqual(12)
  await expect(wall.getByText('Demo', { exact: true })).toHaveCount(count)
  await expect(rows.filter({ hasText: /Replay, \d{4}-\d{2}-\d{2} to|No replay to show yet/ })).toHaveCount(count)
  await expect(rows.first()).toContainText('A read-only example. It cannot be followed or remixed.')
  await expect(wall.getByRole('link', { name: 'Follow with test money' })).toHaveCount(0)

  // Ordering by a replay figure keeps every post on the page, and the tally matches the rows.
  await page.getByLabel('Order', { exact: true }).selectOption('result')
  await expect(page).toHaveURL(/first=result/)
  await expect(rows).toHaveCount(count)
  const summary = (await page.locator('.com-count').textContent()) ?? ''
  const lost = Number(summary.match(/(\d+) lost/)?.[1] ?? 0)
  await expect(rows.filter({ hasText: /Lost \$/ })).toHaveCount(lost)
  expect(Number(summary.match(/(\d+) gained/)?.[1] ?? 0) + lost).toBeLessThanOrEqual(count)
  await expect(page.getByText('Losses stay on the page in every order.', { exact: false })).toBeVisible()
  await expect(page.getByText('says nothing about what happens next', { exact: false })).toBeVisible()
  await shot(page, '02-discover-result-first-desktop')

  // Filtering to the losers shows exactly that many, each with its sign and what the percentage is measured on.
  if (lost > 0) {
    await page.getByLabel('How the 30-day replay ended').selectOption('lost')
    await expect(rows).toHaveCount(lost)
    await expect(rows.first()).toContainText(/\(\u2212[\d.]+% of that \$100\)/)
    await shot(page, '03-discover-lost-only-desktop')
    await page.getByLabel('How the 30-day replay ended').selectOption('any')
  }

  // The theme comes from the server: choosing one keeps only posts that carry it.
  const themes = await page.getByLabel('Theme', { exact: true }).locator('option').allTextContents()
  expect(themes.length).toBeGreaterThan(2)
  await page.getByLabel('Theme', { exact: true }).selectOption('Broad market')
  await expect(page).toHaveURL(/about=Broad\+market/)
  const themed = await rows.count()
  expect(themed).toBeGreaterThan(0)
  expect(themed).toBeLessThan(count)
  await expect(rows.filter({ hasText: 'Broad market' })).toHaveCount(themed)
  await shot(page, '06-discover-theme-desktop')

  // A search nothing answers says so and offers the way back.
  await page.getByLabel(SEARCH).fill('zzzz-nothing')
  await expect(page.getByText('No post fits that.', { exact: false })).toBeVisible()
  await shot(page, '04-discover-nothing-fits-desktop')
  await page.getByRole('button', { name: 'Clear search and filters' }).click()
  await expect(page).not.toHaveURL(/show=|first=|ended=|about=|q=/)

  // An example opens with its replay, says what it is, and offers neither follow nor remix, even when asked by address.
  await page.goto('/post/demo-0?do=follow')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Demo')
  await expect(page.getByText('A read-only example that shows how a post works.', { exact: false })).toBeVisible()
  await expect(page.getByRole('img', { name: /price/ })).toBeVisible()
  await expect(page.getByText('Replay, not a trade.')).toBeVisible()
  await expect(page.getByRole('button', { name: /Follow/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Remix', exact: true })).toHaveCount(0)
  await shot(page, '11-post-demo-desktop')
  await page.goto('/post/demo-3')
  await expect(page.getByRole('img', { name: /price/ })).toBeVisible()
  await shot(page, '12-post-demo-daily-desktop')

  // A link to nothing says so and leads back.
  await page.goto('/post/not-a-post')
  await expect(page.getByText('This post is not here.')).toBeVisible()
  await page.getByRole('link', { name: 'Back to Discover' }).click()
  await expect(page).toHaveURL(/\/discover/)

  // Nothing published and nobody following: the fees page says what to do next.
  await page.goto('/earnings')
  await expect(page.getByText('Nobody has followed your posts yet', { exact: false })).toBeVisible()
  await expect(page.getByText('You have no post on Discover.', { exact: false })).toBeVisible()
  await expect(page.getByText('No profit sharing is collected.', { exact: false })).toBeVisible()
  await shot(page, '14-earnings-empty-desktop')
})
