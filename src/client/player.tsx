import { useEffect, useRef, useState } from 'preact/hooks'
import { AUDIO_CHUNK_MS, CLIP_MS, type Action, type AudioControl, type RoomView } from '../shared'
import { decodePcm, ensureAudioRunning, getAudioContext, unlockAudio } from './audio'
import { Icon } from './icons'

type Props = {
  room: RoomView
  offset: number
  send: (action: Action) => void
}

function clock(ms: number) {
  const seconds = Math.ceil(Math.max(0, ms) / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

export function Listening({ room, offset, send }: Props) {
  const state = useRef({ room, offset, send })
  state.current = { room, offset, send }
  const { number, full, durationMs = CLIP_MS } = room
  const [elapsed, setElapsed] = useState(0)
  const [liveStartAt, setLiveStartAt] = useState<number | undefined>(room.startAt)
  const [blocked, setBlocked] = useState(false)
  const [heard, setHeard] = useState(false)
  const [issue, setIssue] = useState('')
  const [slow, setSlow] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [connected, setConnected] = useState(false)
  const displayStart = room.startAt ?? liveStartAt
  const allReady = room.readyCount === room.players.length
  const startRef = useRef<number | undefined>(displayStart)
  startRef.current = displayStart

  useEffect(() => {
    if (room.startAt) setLiveStartAt(room.startAt)
  }, [room.startAt])

  useEffect(() => {
    let disposed = false
    let ws: WebSocket | undefined
    let reconnectTimer: number | undefined
    let endTimer: number | undefined
    let readySent = false
    let streamStartAt = state.current.room.startAt
    // Map server time onto this AudioContext's clock once per stream. Scheduling
    // every chunk from one anchor keeps consecutive buffers exactly contiguous;
    // recomputing per chunk from Date.now() adds 1–2 ms seams ten times a second.
    let anchor: number | undefined
    const sources = new Set<AudioBufferSourceNode>()

    function stopSources() {
      for (const source of sources) {
        try { source.stop() } catch {}
      }
      sources.clear()
    }
    function clearEnd() {
      if (endTimer) clearTimeout(endTimer)
      endTimer = undefined
    }
    function scheduleEnd(start: number) {
      clearEnd()
      const ctx = getAudioContext()
      if (!ctx) return
      const { room: current, offset: off } = state.current
      const remaining = start + (current.durationMs ?? CLIP_MS) - (Date.now() + off)
      endTimer = window.setTimeout(stopSources, Math.max(0, remaining))
    }
    function markReady() {
      if (disposed) return
      const ctx = getAudioContext()
      if (!ctx) {
        setIssue('This browser can’t play audio.')
        return
      }
      if (ctx.state !== 'running') {
        setBlocked(true)
        return
      }
      setBlocked(false)
      if (readySent) return
      readySent = true
      state.current.send({ type: 'ready', number })
    }
    function schedulePcm(seq: number, bytes: Uint8Array) {
      const ctx = getAudioContext()
      if (!ctx || ctx.state !== 'running') {
        setBlocked(true)
        return
      }
      const start = streamStartAt ?? state.current.room.startAt
      if (start === undefined) return
      const decoded = decodePcm(seq, bytes)
      if (!decoded) return
      const chunkSeconds = AUDIO_CHUNK_MS / 1000
      if (anchor === undefined) {
        const delay = (start + seq * AUDIO_CHUNK_MS - (Date.now() + state.current.offset)) / 1000
        anchor = delay > 0.05
          ? ctx.currentTime + delay - seq * chunkSeconds
          : ctx.currentTime + 0.12 - seq * chunkSeconds
      }
      let when = anchor + seq * chunkSeconds
      if (when < ctx.currentTime + 0.02) {
        // A late/replayed chunk arrived after its slot: restart the anchor just
        // ahead of now so this and later chunks stay contiguous.
        anchor = ctx.currentTime + 0.06 - seq * chunkSeconds
        when = anchor + seq * chunkSeconds
      }
      const source = ctx.createBufferSource()
      source.buffer = decoded.buffer
      source.connect(ctx.destination)
      sources.add(source)
      source.onended = () => sources.delete(source)
      try {
        source.start(when)
        setHeard(true)
      } catch {}
    }
    function onMessage(event: MessageEvent) {
      if (typeof event.data === 'string') {
        try {
          const message = JSON.parse(event.data) as AudioControl
          if (message.number !== number) return
          if (message.type === 'start') {
            streamStartAt = message.startAt
            anchor = undefined
            setLiveStartAt(message.startAt)
            scheduleEnd(message.startAt)
          } else if (message.type === 'stop') {
            anchor = undefined
            stopSources()
            clearEnd()
          }
        } catch {}
        return
      }
      if (!(event.data instanceof ArrayBuffer) || event.data.byteLength <= 4) return
      const seq = new DataView(event.data).getUint32(0, false)
      schedulePcm(seq, new Uint8Array(event.data, 4))
    }
    function connect() {
      if (disposed) return
      const protocol = location.protocol === 'https:' ? 'wss://' : 'ws://'
      const socket = new WebSocket(protocol + location.host + '/api/audio?number=' + number)
      ws = socket
      socket.binaryType = 'arraybuffer'
      socket.onopen = () => {
        if (disposed) return
        setConnected(true)
        markReady()
      }
      socket.onmessage = onMessage
      socket.onclose = () => {
        if (disposed) return
        setConnected(false)
        stopSources()
        clearEnd()
        if (ws === socket) ws = undefined
        reconnectTimer = window.setTimeout(connect, 900)
      }
      socket.onerror = () => { try { socket.close() } catch {} }
    }

    streamStartAt = state.current.room.startAt
    connect()
    const slowTimer = window.setTimeout(() => setSlow(true), 8000)
    return () => {
      disposed = true
      clearTimeout(slowTimer)
      clearTimeout(reconnectTimer)
      clearEnd()
      stopSources()
      try { ws?.close() } catch {}
    }
  }, [number, attempt])

  useEffect(() => {
    const timer = window.setInterval(() => {
      const start = startRef.current
      const { offset: off, room: current } = state.current
      setElapsed(start ? Math.max(0, Date.now() + off - start) : 0)
      if (start && current.durationMs && Date.now() + off >= start + current.durationMs) {
        setElapsed(current.durationMs)
      }
    }, 100)
    return () => clearInterval(timer)
  }, [])

  return <section class="panel listening" data-audio={heard ? 'playing' : 'waiting'}>
    <p class="eyebrow">Round {number}</p>
    <div class={'vinyl' + (displayStart ? ' spinning' : '')} aria-hidden="true"><Icon name="headphones" size={40}/></div>
    <h1>{displayStart ? clock(durationMs - elapsed) : 'Headphones on'}</h1>
    {displayStart ? <div class="meter"><div style={{ width: Math.max(0, 100 - 100 * elapsed / durationMs) + '%' }} /></div>
      : !blocked && !issue && <p>{allReady ? 'Starting Spotify…' : `${room.readyCount} of ${room.players.length} ready`}</p>}
    {!displayStart && !connected && !blocked && <p>Connecting audio…</p>}
    {issue && <>
      <p>{issue}</p>
      <button class="primary" onClick={() => location.reload()}>Reload</button>
    </>}
    {blocked && <button class="primary" onClick={() => {
      unlockAudio()
      void ensureAudioRunning().then(ok => {
        if (!ok) return
        setBlocked(false)
        setAttempt(n => n + 1)
      })
    }}><Icon name="spotify"/>Enable audio</button>}
    {!displayStart && slow && <button class="text-btn" onClick={() => send({ type: 'cancel', number })}>Back to room</button>}
    {displayStart && full && room.host && <button class="secondary" onClick={() => send({ type: 'end', number })}>Vote now</button>}
  </section>
}
