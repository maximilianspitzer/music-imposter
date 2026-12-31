import { expect, test } from 'bun:test'
import { pcmToChannels } from '../src/client/audio'

test('decodes interleaved stereo s16le PCM chunks', () => {
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setInt16(0, 32767, true)
  view.setInt16(2, -32768, true)
  view.setInt16(4, 0, true)
  view.setInt16(6, 16384, true)
  const [left, right] = pcmToChannels(bytes)
  expect(left).toHaveLength(2)
  expect(right).toHaveLength(2)
  expect(left[0]).toBeCloseTo(1, 3)
  expect(right[0]).toBeCloseTo(-1, 3)
  expect(left[1]).toBe(0)
  expect(right[1]).toBeCloseTo(0.5, 3)
})
