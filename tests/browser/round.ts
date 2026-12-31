import { test, expect, type Page } from '@playwright/test'

async function openPlayer(page: Page, name: string, path = '/') {
  await page.goto(path)
  const input = page.getByLabel('Your name')
  await input.fill(name)
  await expect(input).toHaveValue(name)
}

async function leave(pages: Page[]) {
  await Promise.all(pages.map(async page => {
    await page.getByRole('button', { name: 'Leave' }).click()
    await expect(page.getByText('Create room')).toBeVisible()
    await page.close()
  }))
}

test('local audio, invitation, timed round, voting and rematch', async ({ browser }, testInfo) => {
  const [host, second, third] = await Promise.all([1440, 390, 320].map(width =>
    browser.newPage({ viewport: { width, height: width > 500 ? 900 : 740 } })))
  const pages = [host, second, third]
  const shot = (page: Page, name: string) => page.screenshot({ path: testInfo.outputPath(name + '.png'), fullPage: true, animations: 'disabled' })
  await openPlayer(host, 'Sal')
  await expect(host.getByText('Create room')).toBeVisible()
  await host.getByText('Create room').click()
  const code = await host.locator('.copy strong').innerText({ timeout: 5000 })
  await host.reload()
  await expect(host.locator('.copy strong')).toHaveText(code)
  await Promise.all([
    openPlayer(second, 'Kim', '?room=' + code),
    openPlayer(third, 'Ali', '?room=' + code),
  ])
  await expect(second.getByLabel('Room code')).toHaveValue(code)
  await second.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(third.getByLabel('Room code')).toHaveValue(code)
  await third.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(host.getByText('Start round')).toBeVisible()
  await shot(host, 'room')
  await host.getByText('Start round').click()
  for (const page of pages) {
    await expect(page.locator('.meter')).toBeVisible({ timeout: 9000 })
    await expect(page.locator('.listening')).toHaveAttribute('data-audio', 'playing', { timeout: 9000 })
    await expect(page.locator('iframe, audio')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText(/Night Drive|Sidewalk Shuffle|Enable audio/)
  }
  const rooms = await Promise.all(pages.map(page => page.evaluate(async () =>
    (await (await fetch('/api/game')).json()).room)))
  expect(new Set(rooms.map(room => room.startAt)).size).toBe(1)
  expect(new Set(rooms.map(room => room.durationMs))).toEqual(new Set([30000]))
  const ids = rooms.map(room => room.track.id)
  const odd = ids.findIndex(id => ids.filter(other => other === id).length === 1)
  expect(odd).toBeGreaterThanOrEqual(0)
  expect(rooms[0].track.title).toBeUndefined()
  const heardAt = Date.now()
  await shot(second, 'listening')
  await host.getByText('Who’s the imposter?').first().waitFor({ timeout: 33000 })
  await expect(second.getByText('Who’s the imposter?')).toBeVisible()
  await expect(third.getByText('Who’s the imposter?')).toBeVisible()
  expect(Date.now() - heardAt).toBeGreaterThan(27000)
  await shot(second, 'vote')
  for (const [i, page] of pages.entries()) {
    await expect(page.locator('.player').filter({ hasText: '(you)' })).toBeDisabled()
    await page.locator('.player').nth(i === odd ? (odd + 1) % 3 : odd).click()
    if (i !== 2) await expect(page.getByText(/Vote locked/)).toBeVisible()
  }
  for (const page of pages) {
    await expect(page.getByText('Caught!')).toBeVisible()
    await expect(page.locator('.song')).toHaveCount(2)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await shot(second, 'results')
  await host.getByLabel('Music source').selectOption('liked')
  await host.getByText('Next round').click()
  await expect(third.getByText('Round 2')).toBeVisible()
  await host.getByRole('button', { name: 'Leave' }).click()
  await expect(second.getByText('Host', { exact: true })).toBeVisible()
  await host.close()
  await leave([second, third])
})

test('four players share one clock for full songs and the host can end early', async ({ browser }, testInfo) => {
  const pages = await Promise.all([390, 320, 420, 375].map(width =>
    browser.newPage({ viewport: { width, height: 800 } })))
  const [host, second, , phone] = pages
  await openPlayer(host, 'Max')
  await host.getByText('Create room').click()
  const code = await host.locator('.copy strong').innerText()
  await Promise.all(pages.slice(1).map(async (page, i) => {
    await openPlayer(page, 'Player' + i, '?room=' + code)
    await page.getByRole('button', { name: 'Join', exact: true }).click()
  }))
  await expect(host.getByLabel('Music source')).toHaveValue('mix')
  await host.getByLabel('Music source').selectOption('techno')
  await host.getByLabel('Round length').selectOption('full')
  await expect(second.getByLabel('Music source')).toHaveCount(0)
  await expect(host.getByText('Start round')).toBeVisible()
  await host.screenshot({ path: testInfo.outputPath('four.png'), fullPage: true })
  await host.getByText('Start round').click()
  for (const page of pages) {
    await expect(page.locator('.meter')).toBeVisible({ timeout: 9000 })
    await expect(page.locator('.listening')).toHaveAttribute('data-audio', 'playing', { timeout: 9000 })
    await expect(page.locator('audio,iframe')).toHaveCount(0)
    await expect(page.locator('h1')).toHaveText(/^3:0/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  const snapshots = await Promise.all(pages.map(page => page.evaluate(async () =>
    (await (await fetch('/api/game')).json()).room)))
  expect(new Set(snapshots.map(room => room.startAt)).size).toBe(1)
  expect(new Set(snapshots.map(room => room.durationMs))).toEqual(new Set([183000]))
  expect([1, 3]).toContain(snapshots.filter(r => r.track.id === 'song0').length)
  for (const room of snapshots) expect(room.track.title).toBeUndefined()
  await host.getByText('Vote now').click()
  for (const page of pages) {
    await expect(page.getByText('Who’s the imposter?')).toBeVisible()
    await expect(page.locator('.meter')).toHaveCount(0)
  }
  expect(phone).toBeTruthy()
  await leave(pages)
})

test('pair page shows pairing links and both-ready state', async ({ page }) => {
  const pairing = {
    slot: 'cohost', name: 'Co-host', deviceName: 'Music Imposter Co-host',
    installed: true, reachable: true, paired: false, ready: false, configured: false,
    pairing: { url: 'https://spotify.com/pair?code=ABC123', code: 'ABC123' },
  }
  const host = {
    slot: 'host', name: 'Host', deviceName: 'Music Imposter Host',
    installed: true, reachable: true, paired: true, ready: true, configured: true,
  }
  await page.route('/api/broadcasters', route => route.fulfill({
    json: { broadcasters: { host, cohost: pairing } },
  }))
  await page.goto('/pair')
  await expect(page.getByRole('heading', { name: 'Spotify broadcasters' })).toBeVisible()
  await expect(page.locator('.pair-card.ready')).toHaveCount(1)
  await expect(page.locator('.pair-code')).toHaveText('ABC123')
  await expect(page.getByRole('link', { name: /Approve in Spotify/ }))
    .toHaveAttribute('href', 'https://spotify.com/pair?code=ABC123')
  await expect(page.getByText('Host is ready.')).toBeVisible()
  await page.unroute('/api/broadcasters')
  await page.reload()
  await expect(page.locator('.pair-card.ready')).toHaveCount(2)
  await expect(page.getByText('Both broadcasters are ready.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open game' })).toHaveAttribute('href', '/')
})

test('names are required and the solo test round plays locally', async ({ browser }) => {
  const [home, tester] = await Promise.all([browser.newPage(), browser.newPage()])
  await home.goto('/')
  await expect(home.getByText('Create room')).toBeDisabled()
  await home.getByLabel('Your name').fill('Dana')
  await expect(home.getByText('Create room')).toBeEnabled()
  await openPlayer(tester, 'Solo', '?test=1')
  await tester.getByText('Test playback').click()
  await expect(tester.locator('.meter')).toBeVisible({ timeout: 9000 })
  await expect(tester.locator('.listening')).toHaveAttribute('data-audio', 'playing', { timeout: 9000 })
  await tester.getByRole('button', { name: 'Leave' }).click()
  await expect(tester.getByText('Test playback')).toBeVisible()
  await Promise.all([home.close(), tester.close()])
})
