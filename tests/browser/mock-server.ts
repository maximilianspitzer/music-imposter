// Test entry point only. Uses the mock broadcaster and mock catalog data.
process.env.BROADCASTER_DRIVER = 'mock'
process.env.PORT = '4317'
process.env.HOST = '127.0.0.1'

await import('../../src/server/index')
export {}
