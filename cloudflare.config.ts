import { bindings, defineConfig, exports } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'music-imposter',
    entrypoint: './src/server/worker.ts',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    workersDev: true,
    previewUrls: false,
    observability: {
      enabled: true, redactQueryString: true,
      logs: { enabled: true, invocationLogs: false },
    },
    env: {
      SPOTIFY_CLIENT_ID: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
    exports: {
      Rooms: exports.durableObject({ storage: 'sqlite' }),
    },
  },
})
