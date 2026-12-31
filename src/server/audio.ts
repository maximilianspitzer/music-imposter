import type { BroadcastManager, AudioSink } from './broadcast'
import { COOKIE_NAME, readCookie } from './identity'

export type AudioData = { playerId: string; number?: number }

export function createAudioHandlers(manager: BroadcastManager): Bun.WebSocketHandler<AudioData> {
  const registered = new WeakMap<object, { playerId: string; sink: AudioSink }>()
  return {
    data: {} as AudioData,
    open(ws) {
      const { playerId } = ws.data
      const sink: AudioSink = {
        control(message) {
          try { ws.send(JSON.stringify(message)) } catch {}
        },
        pcm(seq, bytes) {
          const frame = new Uint8Array(4 + bytes.length)
          new DataView(frame.buffer).setUint32(0, seq, false)
          frame.set(bytes, 4)
          try { ws.send(frame) } catch {}
        },
      }
      registered.set(ws, { playerId, sink })
      manager.joinSink(playerId, sink)
    },
    close(ws) {
      const entry = registered.get(ws)
      if (!entry) return
      manager.removeSink(entry.playerId, entry.sink)
      registered.delete(ws)
    },
    message() {},
  }
}

export function handleAudioUpgrade(
  req: Request,
  server: Bun.Server<AudioData>,
  manager: BroadcastManager,
): Response | undefined {
  if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Upgrade required', { status: 426 })
  }
  const playerId = readCookie(req.headers.get('cookie'), COOKIE_NAME)
  if (!playerId) return new Response(null, { status: 401 })
  const number = Number(new URL(req.url).searchParams.get('number'))
  const upgraded = server.upgrade(req, {
    data: { playerId, number: Number.isFinite(number) ? number : undefined },
  })
  if (!upgraded) return new Response('Upgrade failed', { status: 400 })
  return undefined
}
