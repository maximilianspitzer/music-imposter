import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { CLIP_MS, type Action, type RoomView } from '../shared'
import { activatePremium, getPremium, type Premium } from './premium'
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
  const device = useRef<Premium | null>(null)
  const tick = useRef(() => {})
  const state = useRef({ room, offset })
  state.current = { room, offset }
  const [detail, setDetail] = useState('')
  const [issue, setIssue] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [blocked, setBlocked] = useState(false)
  const [slow, setSlow] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const { number, startAt, playAt, full, durationMs = CLIP_MS } = room

  // Diagnostics must never supersede a poll or delay a playback action.
  function trace(event: string) {
    void fetch('/api/game', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'audioTrace', number, event }),
    }).catch(() => {})
  }

  useLayoutEffect(() => {
    const track = room.track!
    const duration = full ? track.durationMs : CLIP_MS
    let disposed = false
    let cued = false
    let started = false
    let playing = false
    let held = false
    const base = full ? 0 : Math.min(30000, Math.floor((track.durationMs - CLIP_MS) / 2))
    let nextSync = 0
    let watchdog: number
    let startTimer: number
    let stopTimer: number
    const slowTimer = window.setTimeout(() => setSlow(true), 8000)
    const now = () => Date.now() + state.current.offset
    const elapsed = () => state.current.room.startAt ? Math.max(0, now() - state.current.room.startAt) : 0

    function stop() {
      disposed = true
      clearTimeout(slowTimer)
      clearTimeout(startTimer)
      clearTimeout(stopTimer)
      clearTimeout(watchdog)
      device.current?.stop()
      device.current = null
    }

    function failed(reason: string, message?: string) {
      if (disposed) return
      stop()
      setBlocked(false)
      setDetail(room.players.length === 1 ? message ?? '' : '')
      setIssue(reason)
      send({ type: 'audioIssue', number, reason })
    }

    function blocked() {
      if (disposed) return
      clearTimeout(watchdog)
      setBlocked(true)
      trace('blocked')
    }

    function unblocked() {
      clearTimeout(watchdog)
      setBlocked(false)
    }

    function play() {
      if (disposed || started || !cued || !device.current) return
      if (elapsed() >= duration) return stop()
      started = true
      watchdog = window.setTimeout(() => failed('play-timeout'), 7000)
      device.current.play({ blocked, failed, playing() {
        if (disposed) return
        unblocked()
        playing = true
        nextSync = elapsed() + 1500
        if (!state.current.room.startAt) {
          send({ type: 'playing', number })
          // Don't let an early phone keep playing while another needs a tap.
          watchdog = window.setTimeout(() => {
            if (disposed || state.current.room.startAt || !playing) return
            held = true
            cued = started = playing = false
            trace('hold')
            device.current?.hold()
          }, 1200)
        } else trace('resumed')
      } })
    }

    function cue(player: Premium) {
      if (disposed) return
      unblocked()
      cued = started = playing = false
      device.current = player
      watchdog = window.setTimeout(() => failed('cue-timeout'), 9000)
      player.cue(track.id, base + elapsed(), { trace, blocked, failed, ready() {
        if (disposed) return
        unblocked()
        cued = true
        if (!state.current.room.playAt) send({ type: 'ready', number })
        else schedule()
      } })
    }

    function schedule() {
      if (disposed) return
      clearTimeout(startTimer)
      clearTimeout(stopTimer)
      const { playAt, startAt } = state.current.room
      const target = held ? startAt : playAt
      if (target && cued && !started) startTimer = window.setTimeout(play, Math.max(0, target - now()))
      if (startAt) {
        stopTimer = window.setTimeout(stop, Math.max(0, startAt + duration - now()))
      }
    }
    tick.current = schedule
    getPremium().then(player => {
      if (disposed) return
      if (player) cue(player)
      else failed('device')
    })
    // Enforce a local cutoff even if a phone loses the room connection.
    const interval = window.setInterval(() => {
      if (!state.current.room.startAt) return
      const time = elapsed()
      setElapsed(time)
      if (disposed || !playing || time < nextSync || time >= duration) return
      device.current?.sync(base + time)
      nextSync = time + 5000
    }, 100)
    window.addEventListener('pagehide', stop)
    return () => {
      clearInterval(interval)
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [number, attempt])

  useEffect(() => tick.current(), [playAt, startAt, offset])

  return <section class="panel listening">
    <p class="eyebrow">Round {number}</p>
    <div class={'vinyl' + (startAt ? ' spinning' : '')} aria-hidden="true"><Icon name="headphones" size={40}/></div>
    <h1>{startAt ? clock(durationMs - elapsed) : 'Headphones on'}</h1>
    {startAt ? <div class="meter"><div style={{ width: Math.max(0, 100 - 100 * elapsed / durationMs) + '%' }} /></div>
      : !blocked && !issue && <p>{room.readyCount} of {room.players.length} {playAt ? 'started' : 'ready'}</p>}
    {issue && <>
      <p>Spotify · {issue}</p>
      {detail && <p style={{ overflowWrap: 'anywhere' }}>{detail}</p>}
      <button class="primary" onClick={() => {
        trace('retry')
        if (['play-404', 'transfer-404', 'device', 'token', 'authentication_error', 'initialization_error', 'account_error'].includes(issue)) return location.reload()
        activatePremium()
        setIssue('')
        setAttempt(n => n + 1)
      }}>Retry audio</button>
    </>}
    {blocked && <button class="primary" onClick={() => { trace('retry'); device.current?.retry() }}><Icon name="spotify"/>Enable audio</button>}
    {!startAt && slow && <button class="text-btn" onClick={() => send({ type: 'cancel', number })}>Back to room</button>}
    {startAt && full && room.host && <button class="secondary" onClick={() => send({ type: 'end', number })}>Vote now</button>}
  </section>
}
