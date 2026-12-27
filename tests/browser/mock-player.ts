import { expect, type Page } from '@playwright/test'

type Mode = 'free' | 'premium' | 'mobile' | 'audio'

export async function player(page: Page, name: string, invitation = '', mode: Mode = 'premium') {
  await page.route(/^https:/, async route => {
    const url = new URL(route.request().url())
    if (url.origin === 'https://accounts.spotify.com') {
      expect(url.searchParams.get('code_challenge_method')).toBe('S256')
      expect(url.searchParams.get('scope')?.split(' ').sort()).toEqual([
        'streaming', 'user-library-read', 'user-modify-playback-state', 'user-read-email', 'user-read-private',
      ])
      const callback = new URL(url.searchParams.get('redirect_uri')!)
      callback.searchParams.set('state', url.searchParams.get('state')!)
      callback.searchParams.set('code', name)
      return route.fulfill({ status: 302, headers: { location: callback.href } })
    }
    if (url.href === 'https://sdk.scdn.co/spotify-player.js') {
      return route.fulfill({ contentType: 'application/javascript', body: `
        window.Spotify = {Player: class {
          constructor(opts) { this.opts = opts; this.events = {}; this.volume = .7; window.sdk = this }
          addListener(type, cb) { this.events[type] = cb }
          async connect() {
            this.opts.getOAuthToken(token => {
              if (token !== ${JSON.stringify(name)}) throw Error('Wrong session');
              if (${mode !== 'free'}) this.events.ready({device_id:'local-' + token});
              else this.events.account_error();
            });
            return true;
          }
          disconnect() {}
          async activateElement() { this.activated = navigator.userActivation.isActive; this.activations = (this.activations || 0) + 1 }
          async setVolume(value) {
            if (!${mode === 'mobile'}) this.volume = value;
            if (this.audio) this.audio.volume = this.volume
          }
          async getVolume() { return this.volume }
          async getCurrentState() {
            return {position:this.position + (this.paused ? 0 : Date.now() - this.since),
              paused:this.paused, duration:180000, track_window:{current_track:{uri:this.uri}}};
          }
          async change(paused) {
            if (this.audio) {
              if (paused) this.audio.pause();
              else {
                try { await this.audio.play() }
                catch { this.events.autoplay_failed(); return }
              }
            }
            this.paused = paused;
            this.since = Date.now();
            this.events.player_state_changed(await this.getCurrentState())
          }
          async seek(position) {
            this.position = position;
            this.since = Date.now();
            this.seeks = (this.seeks || 0)+1;
            if (this.audio) this.audio.currentTime = (position - 30000) / 1000;
          }
          async pause() { await this.change(true) }
          async resume() {
            if (${mode === 'mobile'} && this.activations < 2) {
              this.events.autoplay_failed();
              return;
            }
            await this.change(false)
          }
          async load(track) {
            this.uri = track.uris[0];
            this.position = track.position_ms;
            if (${mode === 'audio'}) {
              this.audio = new Audio('https://audio.test/' + this.uri.split(':').pop());
              this.audio.volume = this.volume;
              this.audio.currentTime = (this.position - 30000) / 1000;
            }
            this.started = Date.now();
            await this.change(${mode === 'mobile'} && !this.attempted);
            this.attempted = true;
          }
        }};
        window.onSpotifyWebPlaybackSDKReady();
      ` })
    }
    if (url.origin === 'https://api.spotify.com' && url.pathname === '/v1/me/player/play') {
      expect(route.request().method()).toBe('PUT')
      expect(url.searchParams.get('device_id')).toBe('local-' + name)
      expect(route.request().headers().authorization).toBe('Bearer ' + name)
      await page.evaluate(track => (window as any).sdk.load(track), route.request().postDataJSON())
      return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' } })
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
