import { expect, test } from '@playwright/test'
import { logIn, signUp } from './helpers'

test('the welcome curve answers a dragged number before any sign-up', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'What if you were right?' })).toBeVisible()
  const drop = page.getByRole('slider', { name: 'Drop from the recent high, in percent' })
  await expect(drop).toHaveText('1.0%')
  const answer = page.locator('.answer .lede')
  await expect(answer).toContainText(/would have bought|never fell/)

  // Keyboard: five steps down makes the rule easier to meet, so it can only find the same or more buys.
  const countAt = async () => Number(((await answer.textContent()) ?? '').match(/bought (\d+) time/)?.[1] ?? 0)
  const before = await countAt()
  await drop.focus()
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
  await expect(drop).toHaveText('0.5%')
  expect(await countAt()).toBeGreaterThanOrEqual(before)
  await expect(page).toHaveURL(/drop=0\.5/)

  // Pointer: dragging right raises the drop again.
  const box = (await drop.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect(drop).not.toHaveText('0.5%')
  await expect(page.getByText('Replay, not a trade.')).toBeVisible()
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
