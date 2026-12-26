import { defineWranglerConfig } from 'wrangler/experimental-config'

// cf deploy delegates Worker bundling to Wrangler. Use Bun for the existing client.
export default defineWranglerConfig({
  build: { command: 'bun run build:client', watchDir: './src/client' },
  assetsDirectory: './dist/client',
  minify: true,
  types: { generate: false },
})
