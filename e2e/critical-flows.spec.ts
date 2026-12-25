// The critical user flows, end to end, against a production build with mock providers:
// register/sign in, targets, search+log, barcode scan+log, meal photo+confirm, supplement,
// totals and charts. No paid keys and no external AI service are needed.
import { expect, test, type Page } from '@playwright/test'
import sharp from 'sharp'

test.describe.configure({ mode: 'serial' })

const email = `e2e-${Date.now()}@example.test`
const password = 'correct horse battery staple'
let page: Page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
})
test.afterAll(async () => page.close())

async function todayEnergy(): Promise<string> {
  await page.goto('/')
  const eaten = page.locator('.ov-stat').first().locator('.ov-v b')
  await expect(eaten).toBeVisible()
  return (await eaten.textContent()) ?? ''
}

test('1. register, sign out and sign in', async () => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/login/)
  await page.getByRole('link', { name: 'Create account' }).click()
  await page.getByLabel('Your name').fill('E2E Tester')
  await page.getByLabel('Email').fill(email)
  // passkeys come first (like openGym); this flow covers the password fallback
  await page.getByRole('button', { name: 'Use a password instead' }).click()
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  // new accounts land in the setup survey; skipping it goes straight to Today
  await expect(page).toHaveURL(/\/welcome/)
  await page.getByRole('button', { name: 'Skip' }).click()
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign in with email and password' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
})

test('2. set nutrition targets', async () => {
  await page.goto('/settings')
  await page.getByRole('link', { name: /Daily targets/ }).click()
  await page.getByLabel('Energy (kcal)').fill('2500')
  await page.getByLabel('Protein (g)').fill('160')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await page.goto('/')
  await expect(page.locator('.ov-stat').nth(0)).toContainText('/2,500')
  await expect(page.locator('.ov-stat').nth(1)).toContainText('/160')
})

test('3. search for a food and log a serving', async () => {
  await page.goto('/add?meal=breakfast')
  await page.getByPlaceholder('Search foods and brands').fill('oats rolled')
  await page.locator('button.lrow', { hasText: 'Oats' }).first().click()
  const dialog = page.getByRole('dialog')
  // switching the unit keeps the quantity; a quick amount sets it in one tap
  await dialog.getByLabel('Unit', { exact: true }).selectOption('g')
  await dialog.locator('.fs-quick .chip', { hasText: /^50$/ }).click()
  await expect(dialog.locator('.fs-energy')).toContainText('190') // 379 kcal/100 g
  await dialog.getByLabel('Amount', { exact: true }).fill('80')
  await expect(dialog.locator('.fs-energy')).toContainText('303')
  await dialog.getByRole('button', { name: /^Log/ }).click()
  await page.goto('/')
  await expect(page.locator('section[aria-label="Breakfast"]').getByText('Oats', { exact: false })).toBeVisible()
  expect(await todayEnergy()).toContain('303')
})

test('4. scan a barcode with the camera and log the product', async () => {
  await page.request.patch('/api/v1/me', { data: { settings: { allergens: ['nuts'] } } })
  await page.goto('/scan?meal=snacks')
  // the fake camera shows EAN-13 3017620422003; the mock Open Food Facts server knows it
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Nutella' })).toBeVisible({ timeout: 30_000 })
  await expect(dialog.getByText('Open Food Facts', { exact: false }).first()).toBeVisible()
  await expect(dialog.getByRole('alert')).toHaveText('Contains nuts, which you avoid.')
  await expect(dialog.getByText('Contains milk, nuts, soy')).toBeVisible()
  await dialog.getByText('Estimate & source', { exact: true }).click()
  await expect(dialog.getByText('ODbL-1.0', { exact: false })).toBeVisible()
  await dialog.getByLabel('Amount', { exact: true }).fill('15')
  await dialog.getByLabel('Unit', { exact: true }).selectOption('g')
  await dialog.getByRole('button', { name: /^Log/ }).click()
  await page.goto('/')
  await expect(page.locator('section[aria-label="Snacks"]').getByText('Nutella').first()).toBeVisible()
})

test('4b. an unknown barcode offers manual entry and contribution', async () => {
  await page.goto('/scan')
  // the fake camera finds Nutella first; close that and type a code instead
  await expect(page.getByRole('dialog')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.getByLabel('Type the barcode').fill('4006381333931')
  await page.getByRole('button', { name: 'Look up' }).click()
  await expect(page.getByText('No product found for 4006381333931.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Add a missing product' })).toBeVisible()
})

test('5. photograph a meal and confirm the AI estimate', async () => {
  await page.goto('/photo?meal=lunch')
  // any real photo will do: the mock provider returns a fixed answer
  const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#c8a060' } }).jpeg().toBuffer()
  await page.getByTestId('photo-input').setInputFiles({ name: 'meal.jpg', mimeType: 'image/jpeg', buffer: jpeg })
  await expect(page.getByText('These are estimates.', { exact: false })).toBeVisible()
  await expect(page.getByRole('region', { name: 'rolled oats' })).toBeVisible()
  // nothing is saved before confirming
  await page.goto('/')
  await expect(page.locator('section[aria-label="Lunch"].meal-empty')).toBeVisible()
  await expect(page.locator('section[aria-label="Lunch"] button.lrow')).toHaveCount(0)
  await page.goBack()
  await page.getByTestId('photo-input').setInputFiles({ name: 'meal.jpg', mimeType: 'image/jpeg', buffer: jpeg })
  const banana = page.getByRole('region', { name: 'banana' })
  await banana.getByLabel('Amount', { exact: true }).fill('130')
  await page.getByRole('button', { name: /Save 2 items/ }).click()
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  const lunch = page.locator('section[aria-label="Lunch"]')
  await expect(lunch.getByText('estimated').first()).toBeVisible()
  await expect(lunch.locator('button.lrow')).toHaveCount(2)
})

test('6. log a supplement', async () => {
  await page.goto('/supplements')
  await page.getByRole('button', { name: 'Find a product' }).first().click()
  await page.getByPlaceholder('Search supplements').fill('creatine')
  await page.getByRole('dialog').locator('button.lrow', { hasText: 'Creatine' }).first().click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByText('Per serving', { exact: false })).toBeVisible()
  await sheet.getByRole('button', { name: 'Log intake' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Taken' })).toBeVisible()
  await expect(page.getByText(/Creatine/).first()).toBeVisible()
})

test('7. daily totals and historical charts', async () => {
  const energy = await todayEnergy()
  expect(Number(energy.replace(/[^\d]/g, ''))).toBeGreaterThan(303)
  await page.goto('/stats')
  await page.getByRole('radio', { name: '1W' }).click()
  await expect(page.getByRole('img', { name: 'Calories' })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Macros' })).toBeVisible()
  await page.getByText('Show as table').first().click()
  await expect(page.getByRole('table').first()).toContainText('kcal')
})

test('8. setup survey fills targets, meals and the supplement stack', async ({ browser }) => {
  const p = await browser.newPage()
  await p.goto('/register')
  await p.getByLabel('Your name').fill('Survey Tester')
  await p.getByLabel('Email').fill(`survey-${Date.now()}@example.test`)
  await p.getByRole('button', { name: 'Use a password instead' }).click()
  await p.getByLabel('Password').fill(password)
  await p.getByRole('button', { name: 'Create account', exact: true }).click()
  await expect(p).toHaveURL(/\/welcome/)
  await p.getByRole('button', { name: "Let's go" }).click()
  await p.getByRole('button', { name: /^Build muscle/ }).click()
  // picking an answer never jumps ahead on its own
  await expect(p.getByRole('heading', { name: "What's your goal?" })).toBeVisible()
  await p.getByRole('button', { name: 'Continue' }).click()
  await p.getByRole('button', { name: /^Steady/ }).click()
  await p.getByRole('button', { name: 'Continue' }).click()
  await p.getByRole('radio', { name: 'Male', exact: true }).click()
  await p.getByLabel('Born in').fill(String(new Date().getFullYear() - 30))
  // an en-US browser starts in feet and pounds; switching units converts what was typed
  await expect(p.getByRole('radio', { name: 'ft · lb' })).toHaveAttribute('aria-checked', 'true')
  await p.getByLabel('Height (ft)').fill('5')
  await p.getByLabel('Height (in)').fill('11')
  await p.getByLabel('Weight').fill('176')
  await p.getByRole('radio', { name: 'cm · kg' }).click()
  await expect(p.getByLabel('Height')).toHaveValue('180')
  await expect(p.getByLabel('Weight')).toHaveValue('79.8')
  await p.getByLabel('Height').fill('180')
  await p.getByLabel('Weight').fill('80')
  await p.getByRole('button', { name: 'Continue' }).click()
  await p.getByRole('button', { name: /Mostly sitting/ }).click()
  await p.getByRole('radio', { name: '4' }).click()
  await p.getByRole('button', { name: 'Continue' }).click()
  // 1780 resting * 1.36 (sitting + 4 training days) + 0.15 % of 80 kg a week (133 kcal a day) = 2553 -> 2550 kcal
  await expect(p.getByText('2,550').first()).toBeVisible()
  await p.getByRole('button', { name: 'Continue' }).click()
  await p.getByRole('switch', { name: 'Pre-workout' }).click()
  await p.getByRole('button', { name: 'Continue' }).click()
  await p.getByRole('button', { name: 'Creatine' }).click()
  await p.getByRole('button', { name: 'Finish setup' }).click()
  await expect(p.getByText("You're all set")).toBeVisible()
  await p.getByRole('button', { name: 'Start tracking' }).click()
  await expect(p.locator('.ov-stat').nth(0)).toContainText('/2,550')
  await expect(p.locator('.ov-stat').nth(1)).toContainText('/160')
  await expect(p.locator('section[aria-label="Pre-workout"]')).toBeVisible()
  await expect(p.getByText('Creatine').first()).toBeVisible()
  // taking a supplement adds a fourth ring for the doses; the compact card lists the four rings
  // beside them and fat (no ring of its own) below
  await expect(p.locator('.ov-side .ov-stat')).toHaveCount(4)
  await expect(p.locator('.ov-side .ov-stat').nth(3)).toContainText('0/1')
  await expect(p.locator('.ov-stats .ov-stat')).toHaveCount(1)
  await p.close()
})

test('9. calendar shows rings per day and opens a day', async () => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Calendar' }).click()
  await expect(page.getByRole('radio', { name: 'Month' })).toHaveAttribute('aria-checked', 'true')
  const today = page.locator('.cal-day.today')
  await expect(today.locator('svg circle').first()).toBeVisible()
  await page.getByRole('radio', { name: 'Week' }).click()
  await expect(page.locator('.cal-row')).toHaveCount(7)
  await page.getByRole('radio', { name: 'Year' }).click()
  await expect(page.locator('.cal-ym')).toHaveCount(12)
  await page.getByRole('radio', { name: 'Month' }).click()
  // the day you came from is selected, with its rings and values below the grid
  await expect(page.locator('.cal-day.today.sel')).toBeVisible()
  await expect(page.locator('.cal-detail')).toContainText('kcal')
  await page.getByRole('link', { name: 'Open day' }).click()
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  // a second tap on the selected day opens it too
  await page.getByRole('link', { name: 'Calendar' }).click()
  await page.locator('.cal-day.today').click()
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
})

test('10. the + button tracks: a supplement is logged without setting anything up', async () => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Track' }).click()
  const hub = page.getByRole('dialog')
  await expect(hub.getByRole('heading', { name: 'Track' })).toBeVisible()
  await hub.getByRole('button', { name: 'Supplement' }).click()
  await page.getByRole('button', { name: 'Log another product' }).click()
  await page.getByPlaceholder('Search supplements').fill('creatine')
  await page.getByRole('dialog').locator('button.lrow', { hasText: 'Creatine' }).first().click()
  const sheet = page.getByRole('dialog')
  // logging comes first; the schedule stays folded away
  await expect(sheet.getByRole('button', { name: 'Log intake' })).toBeVisible()
  await expect(sheet.getByText('Times', { exact: true })).toBeHidden()
  await sheet.getByRole('button', { name: /^\+ / }).click()
  await sheet.getByRole('button', { name: 'Log intake' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Taken' })).toBeVisible()
  await expect(page.locator('.lrow', { hasText: '2 ×' }).first()).toBeVisible()
})

test('11. drinks: a glass of water in one tap, a beer from the sheet, alcohol counted', async () => {
  await page.goto('/')
  const card = page.locator('.water-card')
  await card.getByRole('button', { name: '+250 ml' }).click()
  await expect(card.locator('.water-head b')).toContainText('0.25')
  await card.getByRole('button', { name: /Other/ }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('radio', { name: 'Beer' }).click()
  await sheet.locator('.fs-quick .chip', { hasText: '500 ml' }).click()
  await expect(sheet.locator('.fs-macros')).toContainText('20 gAlcohol') // 3.9 g alcohol per 100 ml = 19.5 g
  await sheet.getByRole('button', { name: /Log 500 ml/ }).click()
  // beer is logged (alcohol counted) but does not count toward the water goal
  await expect(card.locator('.drink-chip')).toHaveCount(2)
  await expect(card.locator('.water-head b')).toContainText('0.25')
  await expect(card.locator('.drink-chip')).toHaveCount(2)
})

test('12. the Foods tab browses categories and opens a food to log', async () => {
  await page.goto('/foods')
  await page.locator('button.lrow', { hasText: 'Dairy' }).first().click()
  await expect(page.locator('.chip.on', { hasText: 'Dairy' })).toBeVisible()
  await page.locator('section.sect-b button.lrow').first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('.fs-energy')).toBeVisible()
  await expect(dialog.getByRole('button', { name: /^Log/ })).toBeEnabled()
})

test('13. offline: water logged without a connection shows at once, survives a reload and is sent once', async () => {
  await page.goto('/')
  const card = page.locator('.water-card')
  await expect(card.locator('.water-head b')).toContainText('0.25')
  // the service worker must control the page before the connection goes away
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15000 }).catch(async () => {
    await page.reload()
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller)
  })
  await page.waitForTimeout(1500) // let the worker warm the screens
  await page.context().setOffline(true)
  await card.getByRole('button', { name: '+250 ml' }).click()
  await expect(card.locator('.water-head b')).toContainText('0.5')
  await expect(page.locator('.sync-pill')).toContainText('1 waiting')
  // a second glass, then taken back again: it never leaves the device
  await card.getByRole('button', { name: '+500 ml' }).click()
  await expect(page.locator('.sync-pill')).toContainText('2 waiting')
  await expect(card.locator('.drink-chip', { hasText: 'Water' })).toContainText('3×')
  await card.locator('.drink-chip', { hasText: 'Water' }).getByRole('button').click()
  await expect(page.locator('.sync-pill')).toContainText('1 waiting')
  // still there after reopening the app offline
  await page.reload()
  await expect(page.locator('.water-card .water-head b')).toContainText('0.5')
  await page.context().setOffline(false)
  await expect(page.locator('.sync-pill')).toHaveCount(0, { timeout: 20000 })
  await page.reload()
  await expect(page.locator('.water-card .water-head b')).toContainText('0.5')
  // grouped per drink: water (2 glasses, sent once each) and the beer
  await expect(page.locator('.water-card .drink-chip')).toHaveCount(2)
  await expect(page.locator('.water-card .drink-chip', { hasText: 'Water' })).toContainText('2×')
})

/** A finger swipe on a row (the gesture only listens to touch pointers). */
async function swipe(sel: string, dx: number) {
  await page.locator(sel).first().evaluate(async (el, dx) => {
    const r = el.getBoundingClientRect()
    const y = r.top + r.height / 2
    const x0 = r.left + r.width / 2
    const fire = (type: string, x: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }))
    fire('pointerdown', x0)
    for (let i = 1; i <= 12; i++) {
      fire('pointermove', x0 + (dx * i) / 12)
      await new Promise((r) => setTimeout(r, 16))
    }
    fire('pointerup', x0 + dx)
  }, dx)
}

test('14. swipe: an entry away and back with Undo; a recent food logged with a swipe', async () => {
  await page.goto('/')
  const rows = page.locator('.card .swrow')
  await expect(rows.first()).toBeVisible()
  const before = await rows.count()
  await swipe('.card .swrow', -320)
  await expect(rows).toHaveCount(before - 1)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(rows).toHaveCount(before)
  // the Add page: swipe a recent food toward the end to log its last portion
  const snacks = page.locator('section[aria-label="Snacks"] .swrow')
  const had = await snacks.count()
  await page.goto('/add?meal=snacks')
  await swipe('section.sect-b .swrow', 320)
  await expect(page.getByText(/logged/i).first()).toBeVisible()
  await page.goto('/')
  await expect(snacks).toHaveCount(had + 1)
})
