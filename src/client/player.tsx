import { useEffect, useRef, useState } from 'preact/hooks'
import { CLIP_MS, type Action, type RoomView } from '../shared'

interface Controller {
  addListener(event: 'ready' | 'playback_started', fn: () => void): void
  play(): void
  pause(): void
  destroy(): void
}
interface EmbedAPI {
  createController(el: HTMLElement, options: { uri: string; width: string; height: number }, callback: (controller: Controller) => void): void
}
declare global {
  interface Window { onSpotifyIframeApiReady?: (api: EmbedAPI) => void }
}

let api: Promise<EmbedAPI> | undefined
function loadPlayer() {
  return api ??= new Promise<EmbedAPI>((resolve, reject) => {
    window.onSpotifyIframeApiReady = resolve
    const script = document.createElement('script')
    script.src = 'https://open.spotify.com/embed/iframe-api/v1'
    script.onerror = () => {
      api = undefined
      script.remove()
      reject(new Error('Spotify player unavailable'))
    }
    document.head.append(script)
  })
}

type Props = {
  room: RoomView
  offset: number
  send: (action: Action) => void
}

export function Listening({ room, offset, send }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const controller = useRef<Controller | null>(null)
  const [ready, setReady] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState<number>()
  const { number, startAt, track } = room

  useEffect(() => {
    let disposed = false
    const target = document.createElement('div')
    box.current!.replaceChildren(target)
    loadPlayer().then(spotify => {
      if (disposed) return
      spotify.createController(target, {
        uri: 'spotify:track:' + track!.id, width: '100%', height: 152,
      }, player => {
        if (disposed) return player.destroy()
        controller.current = player
        player.addListener('ready', () => {
          if (disposed) return
          setReady(true)
          if (!startAt) send({ type: 'ready', number })
        })
        player.addListener('playback_started', () => setPlaying(true))
      })
    }).catch(() => {
      if (!disposed) send({ type: 'failed', number })
    })
    return () => {
      disposed = true
      controller.current?.destroy()
      controller.current = null
    }
  }, [number])

  useEffect(() => {
    // On a reload the clock is already running before the embed is ready.
    if (!startAt || !ready) return
    const elapsed = () => Date.now() + offset - startAt
    const start = window.setTimeout(() => {
      if (elapsed() < CLIP_MS) controller.current?.play()
    }, Math.max(0, -elapsed()))
    const clock = window.setInterval(() => setTime(elapsed()), 100)
    const stop = window.setTimeout(() => {
      controller.current?.pause()
      clearInterval(clock)
      setTime(CLIP_MS)
    }, Math.max(0, CLIP_MS - elapsed()))
    return () => { clearInterval(clock); clearTimeout(start); clearTimeout(stop) }
  }, [startAt, ready])

  const preparing = time == null || time < 0
  return <section class="panel listening">
    <p class="eyebrow">Round {number}</p>
    <h1>{preparing ? 'Headphones on' : Math.max(0, Math.ceil((CLIP_MS - time) / 1000)) + 's'}</h1>
    <div class="meter"><div style={{ width: Math.max(0, 100 - 100 * Math.max(0, time ?? 0) / CLIP_MS) + '%' }} /></div>
    <div ref={box} class="embed" />
    {preparing ? <p>{startAt ? 'Get ready…' : room.readyCount + ' of ' + room.players.length + ' ready'}</p>
      : !playing && time > 1200 && <p>Tap play in Spotify if you can’t hear anything.</p>}
    {!preparing && !playing && time > 5000 && <button class="text-btn" onClick={() => send({ type: 'failed', number })}>Song won’t play?</button>}
  </section>
}
