import { test, expect, type Page } from '@playwright/test'

// The iframe stand-in plays original MP3s. No third-party requests leave the browser.
async function player(page: Page, name: string, invitation = '') {
  await page.route(/^https:/, async route => {
    const url = new URL(route.request().url())
    if (url.origin === 'https://accounts.spotify.com') {
      expect(url.searchParams.get('code_challenge_method')).toBe('S256')
      expect(url.searchParams.get('scope')).toBe('user-library-read')
      const callback = new URL(url.searchParams.get('redirect_uri')!)
      callback.searchParams.set('state', url.searchParams.get('state')!)
      callback.searchParams.set('code', name)
      return route.fulfill({ status: 302, headers: { location: callback.href } })
    }
    if (url.href === 'https://open.spotify.com/embed/iframe-api/v1') {
      return route.fulfill({ contentType: 'application/javascript', body: `
        window.onSpotifyIframeApiReady({createController(el, { uri }, callback) {
          const audio = new Audio('https://audio.test/' + uri.split(':').pop());
          audio.controls = true;
          el.replaceWith(audio);
          callback({
            addListener(event, fn) {
              audio.addEventListener(event === 'ready' ? 'canplay' : 'playing', fn, {once:true});
            },
            play() { audio.play() },
            pause() { audio.pause() },
            destroy() { audio.pause(); audio.remove() },
          });
        }});
      ` })
    }
    if (url.hostname === 'audio.test') {
      return route.fulfill({ contentType: 'audio/mpeg', path: 'tests/audio/' +
        (url.pathname === '/song0' ? 'Night Drive' : 'Sidewalk Shuffle') + '.mp3' })
    }
    return route.abort()
  })
  await page.goto('/' + invitation)
  await page.getByText('Connect with Spotify').click()
  await expect(page.getByLabel('Disconnect Spotify')).toHaveText(name)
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
  await player(host, 'Sal')
  await host.getByText('Create room').click()
  const code = await host.locator('.copy strong').innerText({ timeout: 5000 })
  await host.reload()
  await expect(host.locator('.copy strong')).toHaveText(code)
  await Promise.all([player(second, 'Kim', '?room=' + code), player(third, 'Ali')])
  await expect(second.getByLabel('Room code')).toHaveValue(code)
  await second.getByRole('button', { name: 'Join', exact: true }).click()
  await third.getByText('Join room').click()
  await third.getByLabel('Room code').fill(code.toLowerCase())
  await third.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(host.getByText('Start round')).toBeVisible()
  await shot(host, 'room')
  await host.getByText('Start round').click()
  const srcs = await Promise.all(pages.map(async page => {
    const audio = page.locator('audio')
    await expect(audio).toBeVisible()
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0)
    return audio.getAttribute('src')
  }))
  const odd = srcs.findIndex(src => srcs.filter(s => s === src).length === 1)
  expect(new Set(srcs).size).toBe(2)
  expect(odd).toBeGreaterThanOrEqual(0)
  const heardAt = Date.now()
  await third.reload()
  await expect(third.locator('audio')).toHaveAttribute('src', srcs[2]!)
  await expect.poll(() => third.locator('audio').evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0)
  await expect(host.getByText('Who’s the imposter?')).toBeVisible({ timeout: 33000 })
  expect(Date.now() - heardAt).toBeGreaterThan(28000)
  await expect(second.getByText('Who’s the imposter?')).toBeVisible()
  await shot(second, 'vote')
  for (const [i, page] of pages.entries()) {
    await expect(page.locator('audio')).toHaveCount(0)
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
  await host.getByText('Next round').click()
  await expect(third.getByText('Round 2')).toBeVisible()
  await host.getByRole('button', { name: 'Leave' }).click()
  await expect(second.getByText('Host', { exact: true })).toBeVisible()
  await host.getByLabel('Disconnect Spotify').click()
  await expect(host.getByText('Connect with Spotify')).toBeVisible()
  await Promise.all(pages.map(page => page.close()))
})
