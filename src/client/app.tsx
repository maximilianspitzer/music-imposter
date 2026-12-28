import { render } from 'preact'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { SOURCES, type Source } from '../genres'
import { activatePremium, preparePremium, disconnectPremium, type Connection } from './premium'
import { CODE_LENGTH, MIN_PLAYERS, type Action, type RoomView, type Snapshot, type Track } from '../shared'
import { Icon } from './icons'
import { Listening } from './player'
import mascot from './mascot.webp'

const params = new URLSearchParams(location.search)
const invite = params.get('room')?.toUpperCase().replace(/[^A-Z]/g, '').slice(0, CODE_LENGTH)
const testing = !invite && params.get('test') === '1'
const callbackURL = testing ? '/?test=1' : invite ? '/?room=' + encodeURIComponent(invite) : '/'
const post = (body: object) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

function useGame() {
  const [game, setGame] = useState<Snapshot>()
  const [error, setError] = useState(params.has('error') ? 'Couldn’t connect. Check your Spotify app access.' : '')
  const [retries, setRetries] = useState(0)
  const [busy, setBusy] = useState(false)
  const [device, setDevice] = useState<Connection>('connecting')
  const [offset, setOffset] = useState(0)
  const latest = useRef(0)
  const samples = useRef<{ rtt: number; offset: number }[]>([])
  useLayoutEffect(() => {
    if (!game?.name) return
    const timer = setTimeout(() => setDevice('unavailable'), 12000)
    preparePremium(status => { clearTimeout(timer); setDevice(status) })
    return () => { clearTimeout(timer); disconnectPremium() }
  }, [game?.name])
  const send = useCallback(async (action?: Action) => {
    const sequence = ++latest.current
    if (action) {
      // Unlock sound inside the original tap, before any network requests.
      if (['create', 'join', 'start', 'test', 'vote'].includes(action.type)) activatePremium()
      setBusy(true)
      setError('')
    }
    const before = Date.now()
    try {
      const response = await fetch('/api/game', {
        ...(action ? post(action) : {}), signal: AbortSignal.timeout(action ? 15000 : 5000),
      })
      if (!response.ok) throw new Error()
      const data: Snapshot = await response.json()
      if (sequence !== latest.current) return
      setGame(data)
      setRetries(0)
      // A slow Spotify lookup isn't a clock sample. Favor low-latency polls.
      if (!action || !samples.current.length) {
        const rtt = Date.now() - before
        samples.current = [...samples.current.slice(-9), { rtt, offset: data.now - before - rtt / 2 }]
        setOffset(samples.current.reduce((a, b) => a.rtt < b.rtt ? a : b).offset)
      }
      if (data.error) setError(data.error)
      else if (action) setError('')
      if (data.room && location.search && !testing) history.replaceState(null, '', '/')
    } catch {
      if (sequence === latest.current) setRetries(n => n + 1)
    } finally {
      if (action) setBusy(false)
    }
  }, [])

  useEffect(() => {
    if (busy) return
    if (game && !game.room && !retries) return
    const room = game?.room
    const next = room?.phase === 'loading' ? 250 : 800
    const untilVote = room?.startAt ? room.startAt + room.durationMs! - Date.now() - offset + 20 : next
    const delay = retries ? 1500 : !game ? 0 : Math.max(50, Math.min(next, untilVote))
    const timer = setTimeout(() => send(), delay)
    return () => clearTimeout(timer)
  }, [game, busy, retries, offset, send])

  async function connect() {
    setBusy(true)
    try {
      const response = await fetch('/api/auth/sign-in/social', post({
        provider: 'spotify', callbackURL, errorCallbackURL: callbackURL, disableRedirect: true,
      }))
      const data = await response.json()
      if (!response.ok || !data.url) {
        setError(data.message || 'Spotify is unavailable.')
        setBusy(false)
      } else location.assign(data.url)
    } catch {
      setError('Can’t reach Spotify. Try again.')
      setBusy(false)
    }
  }

  async function disconnect() {
    try {
      const response = await fetch('/api/auth/sign-out', post({}))
      if (!response.ok) throw new Error()
      location.replace('/')
    } catch {
      setError('Couldn’t disconnect. Try again.')
    }
  }
  return { game, busy, device, error: retries ? 'Connection lost. Trying again…' : error, offset, connect, disconnect, send }
}

type Actions = { send: (action: Action) => void; busy: boolean }
function Home({ connected, connect, send, busy, device }: Actions & {
  connected: boolean; connect: () => void; device: Connection
}) {
  const [joining, setJoining] = useState(!!invite && !!location.search)
  const [code, setCode] = useState(invite || '')
  return <section class="home">
    <img class="mascot" alt="" src={mascot} />
    <h1>Music Imposter</h1>
    <p class="tagline">{testing ? '30 seconds · Spotify Premium' : 'One player hears a different song. Who is it?'}</p>
    {!connected ?
      <button class="primary connect" disabled={busy} onClick={connect}>
        <Icon name="spotify" size={27} /> Connect with Spotify
      </button> :
      device === 'connecting' ? <p role="status">Connecting to Spotify…</p> :
      device === 'free' ? <p role="alert">You need Spotify Premium to play.</p> :
      device === 'unavailable' ? <>
        <p role="alert">Spotify couldn’t start. Check that your browser allows protected content.</p>
        <button class="secondary" onClick={() => location.reload()}>Try again</button>
      </> :
      testing ? <button class="primary" disabled={busy} onClick={() => send({ type: 'test' })}>
        <Icon name="headphones"/> {busy ? 'Loading…' : 'Test playback'}
      </button> :
      joining ? <form onSubmit={event => {
        event.preventDefault()
        send({ type: 'join', code })
      }}>
        <input aria-label="Room code" required autoFocus autoComplete="off" autoCapitalize="characters"
          placeholder="Code" maxLength={CODE_LENGTH} value={code}
          onInput={e => setCode(e.currentTarget.value.toUpperCase().replace(/[^A-Z]/g, ''))}/>
        <button class="primary" disabled={busy || code.length !== CODE_LENGTH}>Join <Icon name="arrow" /></button>
        <button type="button" class="icon" aria-label="Cancel" onClick={() => {
          history.replaceState(null, '', '/')
          setJoining(false)
        }}><Icon name="close"/></button>
      </form> : <div class="actions">
        <button class="primary" disabled={busy} onClick={() => send({ type: 'create' })}><Icon name="plus"/> {busy ? 'Loading…' : 'Create room'}</button>
        <button class="secondary" onClick={() => setJoining(true)}>Join room <Icon name="arrow"/></button>
      </div>}
    {testing ? <button class="text-btn" onClick={() => location.assign('/')}>Back to game</button> : <div class="facts">
      <span><Icon name="users" size={18}/>3+ players</span>
      <span><Icon name="spotify" size={18}/>Premium</span>
      <span><Icon name="headphones" size={18}/>Headphones</span>
    </div>}
  </section>
}

function Invite({ link, code }: { link: string; code: string }) {
  const [copied, setCopied] = useState(false)
  return <button class="copy" aria-label="Copy invite link" onClick={async () => {
    try {
      await navigator.clipboard.writeText(link + '/?room=' + code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { window.prompt('Share this link', link + '/?room=' + code) }
  }}>
    <strong>{code}</strong><Icon name={copied ? 'check' : 'link'} size={27}/>
    <span role="status">{copied && 'Copied'}</span>
  </button>
}

function Song({ label, track }: { label: string; track: Track }) {
  return <a class="song" target="_blank" rel="noopener noreferrer" href={'https://open.spotify.com/track/' + track.id}>
    <Icon name="spotify" size={26}/>
    <span><small>{label}</small>{track.title} · {track.artist}</span>
    <Icon name="arrow" size={19}/>
  </a>
}

type Settings = { source: Source; full: boolean }

function Room({ room, send, busy, inviteOrigin, settings, change }: Actions & {
  room: RoomView; inviteOrigin: string; settings: Settings; change: (settings: Settings) => void
}) {
  const { phase, host, number, players, me, myVote, result } = room
  const voting = phase === 'voting'
  const missing = MIN_PLAYERS - players.length
  return <section class="panel">
    {voting ? <>
      <p class="eyebrow">Round {number}</p>
      <h1>Who’s the imposter?</h1>
      <p>{myVote ? 'Vote locked in' : 'Compare clues, then vote.'} · {room.votes}/{players.length}</p>
    </> : result ? <>
      <p class="eyebrow">Round {number}</p>
      <h1>{result.caught ? 'Caught!' : 'Got away!'}</h1>
      <p><b>{result.imposter.name}</b> was the imposter.</p>
    </> : <>
      <p class="eyebrow">Room code</p>
      <Invite link={inviteOrigin} code={room.code}/>
    </>}

    <div class="players">
      {players.map((player, index) => {
        const self = player.id === me
        const picked = myVote === player.id
        const odd = result?.imposter.id === player.id
        const votes = result?.counts[player.id] ?? 0
        const content = <>
          <span class="disc" style={{ '--hue': (index * 77 + 24) % 360 }}/>
          <span class="name">{player.name}{self && <small> (you)</small>}</span>
          {result ? <span>{odd && <small>Imposter · </small>}{votes} {votes === 1 ? 'vote' : 'votes'}</span>
            : voting ? picked ? <Icon name="check"/> : !myVote && !self && <Icon name="arrow"/>
            : index === 0 && <small>Host</small>}
        </>
        return voting ?
          <button key={player.id} disabled={self || !!myVote || busy} class={'player ' + (picked ? 'picked' : '')}
            onClick={() => send({ type: 'vote', number, target: player.id })}>{content}</button>
          : <div key={player.id} class={'player ' + (odd ? 'odd' : '')}>{content}</div>
      })}
    </div>
    {result && <div class="songs">
      <Song label="Everyone else" track={result.common}/>
      <Song label="Imposter" track={result.odd}/>
    </div>}
    {host && !voting && <div class="settings">
      <select aria-label="Music source" value={settings.source} disabled={busy}
        onChange={e => change({ ...settings, source: e.currentTarget.value as Source })}>
        {Object.entries(SOURCES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Round length" value={settings.full ? 'full' : 'clip'} disabled={busy}
        onChange={e => change({ ...settings, full: e.currentTarget.value === 'full' })}>
        <option value="clip">30 seconds</option>
        <option value="full">Full songs</option>
      </select>
    </div>}
    {room.message && <p role="status">{room.message}</p>}
    {!voting && (missing > 0 ? <p>Waiting for {missing} more {missing === 1 ? 'player' : 'players'}…</p>
      : host ? <button class="primary" disabled={busy} onClick={() => send({ type: 'start', ...settings })}>
        {busy ? 'Loading…' : result ? 'Next round' : 'Start round'}<Icon name="arrow"/>
      </button> : <p>Waiting for the host…</p>)}
  </section>
}

function App() {
  const { game, error, busy, device, offset, send, connect, disconnect } = useGame()
  const help = useRef<HTMLDialogElement>(null)
  const [settings, change] = useState<Settings>({ source: 'mix', full: false })
  const room = game?.room
  return <>
    <header>
      {room ? <button class="text-btn" onClick={() => send({ type: 'leave' })}><Icon name="leave" size={20}/>Leave</button>
        : game?.name && <button class="text-btn" aria-label="Disconnect Spotify" title="Disconnect Spotify" onClick={disconnect}>
          {game.name}<Icon name="leave" size={18}/>
        </button>}
      <button class="text-btn help" onClick={() => help.current?.showModal()}><Icon name="help" size={21}/>How to play</button>
    </header>

    {!room ? <Home device={device} connected={!!game?.name} connect={connect} send={send} busy={busy}/> :
      room.track ? <Listening key={room.number} room={room} send={send} offset={offset}/> :
      <Room room={room} send={send} busy={busy} inviteOrigin={game.inviteOrigin} settings={settings} change={change}/>}
    {error && <p role="alert" class="error">{error}</p>}

    <dialog ref={help} aria-labelledby="help-title" onClick={e => { if (e.target === e.currentTarget) help.current?.close() }}>
      <article>
        <button class="icon close" aria-label="Close" onClick={() => help.current?.close()}><Icon name="close"/></button>
        <h2 id="help-title">How to play</h2>
        <ol>
          <li>Connect Spotify Premium and share the room code with at least two friends.</li>
          <li>Put on headphones. The host starts the music for everyone. One person hears a different song.</li>
          <li>Give clues without naming the song. Vote for the imposter. They escape on a tie.</li>
        </ol>
        <details>
          <summary>Privacy</summary>
          <p>Players see your Spotify name and both songs after voting. Liked Songs draws from the host’s 50 most recent likes.</p>
          <p>Music plays through your Spotify account in this browser and may interrupt another device.</p>
          <p>Your session lasts up to eight hours. Leave the room and tap your name to disconnect. You can also <a href="https://www.spotify.com/account/apps/" target="_blank" rel="noreferrer">remove Spotify access</a>.</p>
        </details>
      </article>
    </dialog>
  </>
}

render(<App/>, document.getElementById('game')!)
