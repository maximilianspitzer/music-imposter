import { test, expect, type Page } from '@playwright/test'
import { player } from './mock-player'

async function leave(pages: Page[]) {
  await Promise.all(pages.map(async page => {
    await page.getByRole('button', { name: 'Leave' }).click()
    await expect(page.getByText('Create room')).toBeVisible()
    await page.close()
  }))
}

test('Spotify sessions, invitation, timed round, voting and rematch', async ({ browser }, testInfo) => {
  const [host, second, third] = await Promise.all([1440, 390, 320].map(width =>
    browser.newPage({ viewport: { width, height: width > 500 ? 900 : 740 } })))
  const pages = [host, second, third]
  const shot = (page: Page, name: string) => page.screenshot({ path: testInfo.outputPath(name + '.png'), fullPage: true, animations: 'disabled' })
  await third.goto('/')
  await third.getByRole('button', { name: 'How to play' }).click()
  await expect(third.getByRole('dialog')).toBeVisible()
  await third.keyboard.press('Escape')
  await shot(third, 'mobile')
  await player(host, 'Sal', '', 'audio')
  await host.getByText('Create room').click()
  const code = await host.locator('.copy strong').innerText({ timeout: 5000 })
  await host.reload()
  await expect(host.locator('.copy strong')).toHaveText(code)
  await Promise.all([player(second, 'Kim', '?room=' + code, 'audio'), player(third, 'Ali', '', 'audio')])
  await expect(second.getByLabel('Room code')).toHaveValue(code)
  await second.getByRole('button', { name: 'Join', exact: true }).click()
  await third.getByText('Join room').click()
  await third.getByLabel('Room code').fill(code.toLowerCase())
  await third.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(host.getByText('Start round')).toBeVisible()
  await shot(host, 'room')
  await host.getByText('Start round').click()
  // The host's click is the only gesture after joining.
  const srcs = await Promise.all(pages.map(async page => {
    await expect(page.locator('.meter')).toBeVisible({ timeout: 9000 })
    await expect(page.locator('iframe, audio')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText(/Night Drive|Sidewalk Shuffle|Enable audio/)
    const sdk = await page.evaluate(() => {
      const {activated, paused, uri, position, volume} = (window as any).sdk
      return {activated, paused, uri, position, volume}
    })
    expect(sdk).toMatchObject({activated:true, paused:false, position:30000, volume:0.7})
    await expect.poll(() => page.evaluate(() => (window as any).sdk.audio.currentTime)).toBeGreaterThan(0)
    return sdk.uri
  }))
  const odd = srcs.findIndex(src => srcs.filter(s => s === src).length === 1)
  expect(new Set(srcs).size).toBe(2)
  expect(odd).toBeGreaterThanOrEqual(0)
  const heardAt = Date.now()
  await shot(second, 'listening')
  await third.reload()
  await expect.poll(() => third.evaluate(() => (window as any).sdk?.uri)).toBe(srcs[2])
  await expect.poll(() => third.evaluate(() => (window as any).sdk?.paused === false ||
    document.body.innerText.includes('Enable audio'))).toBe(true)
  // Reload creates a new audio element without a gesture in the new document.
  if (await third.getByText('Enable audio').isVisible()) await third.getByText('Enable audio').click()
  await expect.poll(() => third.evaluate(() => (window as any).sdk.audio.paused)).toBe(false)
  await expect(host.getByText('Who’s the imposter?')).toBeVisible({ timeout: 33000 })
  expect(Date.now() - heardAt).toBeGreaterThan(28000)
  await expect(second.getByText('Who’s the imposter?')).toBeVisible()
  await shot(second, 'vote')
  for (const [i, page] of pages.entries()) {
    expect(await page.evaluate(() => (window as any).sdk.paused)).toBe(true)
    expect(await page.evaluate(() => (window as any).sdk.audio.paused)).toBe(true)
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
  await host.getByLabel('Disconnect Spotify').click()
  await expect(host.getByText('Connect with Spotify')).toBeVisible()
  await host.close()
  await leave([second, third])
})

test('four Premium players share the clock after a late phone tap and recover drift', async ({ browser }, testInfo) => {
  const pages = await Promise.all([390, 320, 420, 375].map(width =>
    browser.newPage({ viewport: { width, height: 800 } })))
  const [host, second, , phone] = pages
  await player(host, 'Max', '', 'premium')
  await host.getByText('Create room').click()
  const code = await host.locator('.copy strong').innerText()
  await Promise.all(pages.slice(1).map(async (page, i) => {
    await player(page, 'Player' + i, '?room=' + code, page === phone ? 'mobile' : 'premium')
    await page.getByRole('button', { name: 'Join', exact: true }).click()
  }))
  await expect(host.getByLabel('Music source')).toHaveValue('mix')
  await host.getByLabel('Music source').selectOption('techno')
  await host.getByLabel('Round length').selectOption('full')
  await expect(second.getByLabel('Music source')).toHaveCount(0)
  await expect(host.getByText('Start round')).toBeVisible()
  await host.screenshot({path:testInfo.outputPath('four.png'),fullPage:true})
  let transferred = false
  await host.route('https://api.spotify.com/v1/me/player/play*', route =>
    route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }), { times: 1 })
  await host.route('https://api.spotify.com/v1/me/player', route => {
    expect(route.request().method()).toBe('PUT')
    expect(route.request().postDataJSON()).toEqual({ device_ids: ['local-Max'], play: false })
    transferred = true
    return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  await second.route('https://api.spotify.com/v1/me/player/play*', route =>
    route.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' } }), { times: 1 })
  await host.getByText('Start round').click()
  await expect(second.getByText('Spotify · play-503')).toBeVisible()
  await expect(host.getByText('Headphones on')).toBeVisible()
  await second.getByText('Retry audio').click()
  await expect(phone.getByText('Enable audio')).toBeVisible({ timeout: 9000 })
  await expect(host.locator('.meter')).toHaveCount(0)
  await expect.poll(() => host.evaluate(() => (window as any).sdk.paused)).toBe(true)
  expect(transferred).toBe(true)
  await phone.getByText('Enable audio').click()
  for (const page of pages) {
    await expect(page.locator('.meter')).toBeVisible()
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
  const seeks = await second.evaluate(() => {
    const device = (window as any).sdk
    device.position += 5000
    return device.seeks ?? 0
  })
  await expect.poll(() => second.evaluate(() => (window as any).sdk.seeks ?? 0), { timeout: 8000 }).toBeGreaterThan(seeks)
  await expect.poll(async () => {
    const positions = await Promise.all(pages.map(page => page.evaluate(async () =>
      (await (window as any).sdk.getCurrentState()).position)))
    return Math.max(...positions) - Math.min(...positions)
  }).toBeLessThan(800)
  await host.getByText('Vote now').click()
  for (const page of pages) {
    await expect(page.getByText('Who’s the imposter?')).toBeVisible()
    expect(await page.evaluate(() => (window as any).sdk.paused)).toBe(true)
  }
  await leave(pages)
})

test('anonymous sessions and unrelated origins cannot obtain playback credentials', async ({ page, baseURL }) => {
  const api = page.request
  const headers = { origin: baseURL! }
  expect((await api.post('/api/spotify/token', { headers })).status()).toBe(401)
  await player(page, 'Cam')
  expect((await api.get('/api/spotify/token')).status()).toBe(403)
  expect((await api.post('/api/spotify/token', { headers: { origin: 'https://bad.test' } })).status()).toBe(403)
  const token = await api.post('/api/spotify/token', { headers })
  expect(token.headers()['cache-control']).toBe('no-store')
  expect(await token.json()).toEqual({ accessToken: 'Cam' })
  expect(await (await api.get('/api/game')).text()).not.toContain('accessToken')
})

test('Free accounts see a Premium requirement before joining', async ({ page }) => {
  await player(page, 'Free', '?room=ABCD', 'free')
  await expect(page.getByText('You need Spotify Premium to play.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Join', exact: true })).toHaveCount(0)
})

test('solo test survives sign-in and surfaces an SDK error before the clock starts', async ({ page }) => {
  await player(page, 'Solo', '?test=1')
  await page.route('https://api.spotify.com/v1/me/player/play*', async route => {
    await page.evaluate(async track => {
      const sdk = (window as any).sdk
      await sdk.load(track)
      sdk.events.playback_error({ message: 'Test license failure' })
    }, route.request().postDataJSON())
    await route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' } })
  }, { times: 1 })
  await page.getByText('Test playback').click()
  await expect(page.getByText('Test license failure')).toBeVisible()
  await expect(page.locator('.meter')).toHaveCount(0)
  await page.getByText('Retry audio').click()
  await expect(page.locator('.meter')).toBeVisible()
  expect(await page.evaluate(() => (window as any).sdk.seeks ?? 0)).toBe(0)
  await page.getByRole('button', { name: 'Leave' }).click()
  await expect(page.getByText('Test playback')).toBeVisible()
})
