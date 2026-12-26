import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/browser',
  testMatch: 'round.ts',
  timeout: 65_000,
  use: {
    baseURL: 'http://127.0.0.1:4317',
    channel: 'chrome',
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
  },
  webServer: {
    command: 'bun tests/browser/mock-spotify.ts',
    url: 'http://127.0.0.1:4317',
  },
})
