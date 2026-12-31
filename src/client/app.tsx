import { render } from 'preact'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { SOURCES, type Source } from '../genres'
import { unlockAudio } from './audio'
import {
  CODE_LENGTH, MIN_PLAYERS,
  type Action, type BroadcastStatusView, type RoomView, type Snapshot, type Track,
} from '../shared'
import { Icon } from './icons'
import { Listening } from './player'
import mascot from './mascot.webp'

const pairing = location.pathname.replace(/\/+$/, '') === '/pair'
const params = new URLSearchParams(location.search)
const invite = params.get('room')?.toUpperCase().replace(/[^A-Z]/g, '').slice(0, CODE_LENGTH)
const testing = !invite && params.get('test') === '1'
const post = (body: object) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

function useGame() {
  const [game, setGame] = useState<Snapshot>()
  const [error, setError] = useState(params.has('error') ? 'Couldn’t connect. Try again.' : '')
  const [retries, setRetries] = useState(0)
  const [busy, setBusy] = useState(false)
  const [offset, setOffset] = useState(0)
  const latest = useRef(0)
  const samples = useRef<{ rtt: number; offset: number }[]>([])
  const send = useCallback(async (action?: Action) => {
    const sequence = ++latest.current
    if (action) {
      // Unlock sound inside the original tap, before any network requests.
      if (['create', 'join', 'start', 'test', 'vote'].includes(action.type)) unlockAudio()
      setBusy(true)
      setError('')
    }
    const before = Date.now()
    try {
      const response = await fetch('/api/game', {
        ...(action ? post(action) : {}), signal: AbortSignal.timeout(action ? 35000 : 5000),
      })
      if (!response.ok) throw new Error()
      const data: Snapshot = await response.json()
      if (sequence !== latest.current) return
      setGame(data)
      setRetries(0)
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

  return { game, busy, error: retries ? 'Connection lost. Trying again…' : error, offset, send }
}

type Actions = { send: (action: Action) => void; busy: boolean }

function Home({ send, busy, name }: Actions & { name?: string }) {
  const [playerName, setPlayerName] = useState(name ?? '')
  const [joining, setJoining] = useState(!!invite && !!location.search)
  const [code, setCode] = useState(invite || '')
  useEffect(() => {
    if (name) setPlayerName(previous => previous || name)
  }, [name])
  const named = playerName.trim().length > 0
  return <section class="home">
    <img class="mascot" alt="" src={mascot} />
    <h1>Music Imposter</h1>
    <p class="tagline">{testing ? '30 seconds · Local Spotify audio' : 'One player hears a different song. Who is it?'}</p>
    <input class="name-input" aria-label="Your name" placeholder="Your name" maxLength={40}
      autoComplete="nickname" value={playerName}
      onInput={e => setPlayerName(e.currentTarget.value)}/>
    {testing ? <button class="primary" disabled={busy || !named} onClick={() => send({ type: 'test', name: playerName.trim() })}>
        <Icon name="headphones"/> {busy ? 'Loading…' : 'Test playback'}
      </button> :
      joining ? <form onSubmit={event => {
        event.preventDefault()
        if (named && code.length === CODE_LENGTH) send({ type: 'join', code, name: playerName.trim() })
      }}>
        <input aria-label="Room code" required autoFocus autoComplete="off" autoCapitalize="characters"
          placeholder="Code" maxLength={CODE_LENGTH} value={code}
          onInput={e => setCode(e.currentTarget.value.toUpperCase().replace(/[^A-Z]/g, ''))}/>
        <button class="primary" disabled={busy || !named || code.length !== CODE_LENGTH}>Join <Icon name="arrow" /></button>
        <button type="button" class="icon" aria-label="Cancel" onClick={() => {
          history.replaceState(null, '', '/')
          setJoining(false)
        }}><Icon name="close"/></button>
      </form> : <div class="actions">
        <button class="primary" disabled={busy || !named} onClick={() => send({ type: 'create', name: playerName.trim() })}><Icon name="plus"/> {busy ? 'Loading…' : 'Create room'}</button>
        <button class="secondary" disabled={busy} onClick={() => setJoining(true)}>Join room <Icon name="arrow"/></button>
      </div>}
    {testing ? <button class="text-btn" onClick={() => location.assign('/')}>Back to game</button> : <div class="facts">
      <span><Icon name="users" size={18}/>3+ players</span>
      <span><Icon name="headphones" size={18}/>Headphones</span>
      <span><Icon name="spotify" size={18}/>Local audio</span>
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

type BroadcasterMap = Record<'host' | 'cohost', BroadcastStatusView>

function useBroadcasters() {
  const [status, setStatus] = useState<BroadcasterMap>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let stopped = false
    async function load() {
      try {
        const response = await fetch('/api/broadcasters', { cache: 'no-store' })
        if (!response.ok) throw new Error()
        const data = await response.json() as { broadcasters: BroadcasterMap }
        if (stopped) return
        setStatus(data.broadcasters)
        setFailed(false)
      } catch {
        if (!stopped) setFailed(true)
      }
    }
    void load()
    const timer = window.setInterval(load, 2000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [])
  return { status, failed }
}

function PairCard({ status, step }: { status?: BroadcastStatusView; step: number }) {
  if (!status) {
    return <article class="pair-card pending" aria-busy="true">
      <div class="pair-card-head">
        <div class="pair-disc" aria-hidden="true"><Icon name="spotify" size={26}/></div>
        <div class="pair-card-titles">
          <p class="eyebrow">Step {step}</p>
          <h2>{step === 1 ? 'Host' : 'Co-host'}</h2>
        </div>
      </div>
      <p class="pair-status">Checking broadcaster…</p>
    </article>
  }

  let tone: 'ready' | 'wait' | 'bad' = 'wait'
  let heading = 'Not paired yet'
  let detail = 'Waiting for the server’s pairing code.'
  if (status.ready) {
    tone = 'ready'
    heading = 'Ready'
    detail = 'Connected, cued and standing by.'
  } else if (status.pairing) {
    tone = 'wait'
    heading = 'Waiting for approval'
    detail = 'Approve the code in Spotify, then come back to this page.'
  } else if (!status.installed) {
    tone = 'bad'
    heading = 'Broadcaster missing'
    detail = status.error || 'Run “bun run setup:librespot” on the server.'
  } else if (!status.reachable) {
    tone = 'wait'
    heading = status.configured ? 'Connecting to Spotify…' : 'Starting broadcaster…'
    detail = status.error || 'This usually takes a few seconds.'
  } else if (status.paired) {
    tone = 'wait'
    heading = 'Almost ready'
    detail = status.error || 'Connected, waiting for playback to become ready.'
  } else if (status.configured) {
    tone = 'wait'
    heading = 'Connecting to Spotify…'
    detail = 'Using the saved login on this server.'
  } else {
    tone = 'wait'
    heading = 'Pairing code coming up…'
    detail = 'A Spotify link will appear on this card in a moment.'
  }

  const badge = tone === 'ready' ? 'Ready' : tone === 'bad' ? 'Error' : status.pairing ? 'Pair' : 'Pending'
  return <article class={`pair-card ${tone}`}>
    <div class="pair-card-head">
      <div class="pair-disc" aria-hidden="true">
        <Icon name={tone === 'ready' ? 'check' : tone === 'bad' ? 'close' : 'spotify'} size={25}/>
      </div>
      <div class="pair-card-titles">
        <p class="eyebrow">Step {step} · {status.deviceName}</p>
        <h2>{status.name}</h2>
      </div>
      <span class={`pair-badge ${tone}`}>{badge}</span>
    </div>
    <p class="pair-status">{heading}</p>
    <p class="pair-detail">{detail}</p>
    {status.pairing && <div class="pair-pairing">
      <span class="pair-code-label">Pairing code</span>
      <strong class="pair-code">{status.pairing.code}</strong>
      <a class="primary pair-btn" href={status.pairing.url} target="_blank" rel="noreferrer">
        Approve in Spotify <Icon name="arrow" size={19}/>
      </a>
    </div>}
    {tone === 'ready' && <p class="pair-check"><Icon name="check" size={17}/> Spotify account connected</p>}
  </article>
}

function PairPage() {
  const { status, failed } = useBroadcasters()
  const host = status?.host
  const cohost = status?.cohost
  const hostReady = !!host?.ready
  const both = hostReady && !!cohost?.ready
  return <>
    <header>
      <a class="text-btn pair-back" href="/">
        <span class="back-arrow"><Icon name="arrow" size={20}/></span>Back to game
      </a>
    </header>
    <section class="pair">
      <img class="pair-mascot" alt="" src={mascot}/>
      <p class="eyebrow">Server audio</p>
      <h1>Spotify broadcasters</h1>
      <p class="tagline">Pair two Premium accounts once. Music plays from this server, so players only need their name and headphones.</p>

      <div class="pair-grid" aria-live="polite">
        <PairCard status={host} step={1}/>
        <PairCard status={cohost} step={2}/>
      </div>

      {failed && <p role="alert" class="error">Lost contact with the server. Retrying…</p>}

      {both ? <div class="pair-banner ready">
        <div class="pair-banner-icon"><Icon name="check" size={24}/></div>
        <div>
          <strong>Both broadcasters are ready.</strong>
          <p>Open the game and start a round.</p>
        </div>
      </div> : hostReady && cohost ? <div class="pair-banner">
        <div class="pair-banner-icon"><Icon name="spotify" size={24}/></div>
        <div>
          <strong>Host is ready.</strong>
          <p>You can try a 30-second solo test now. Pair Co-host with a second Premium account for full rounds.</p>
        </div>
      </div> : null}

      <div class="pair-links">
        {both && <a class="primary pair-btn" href="/"><Icon name="users" size={21}/> Open game</a>}
        {hostReady && <a class={`${both ? 'secondary' : 'primary'} pair-btn`} href="/?test=1">
          <Icon name="headphones" size={21}/> Test playback
        </a>}
        {!both && <a class="secondary pair-btn" href="/">Open game</a>}
      </div>

      <div class="facts pair-facts">
        <span><Icon name="spotify" size={18}/>2 Premium accounts</span>
        <span><Icon name="headphones" size={18}/>Players need no Spotify</span>
      </div>
      <p class="pair-note">Credentials stay in this server’s <code>.broadcast</code> folder. To reset an account, stop the server and remove its <code>state.json</code>.</p>
    </section>
  </>
}

function GameApp() {
  const { game, error, busy, offset, send } = useGame()
  const help = useRef<HTMLDialogElement>(null)
  const [settings, change] = useState<Settings>({ source: 'mix', full: false })
  const room = game?.room
  return <>
    <header>
      {room ? <button class="text-btn" onClick={() => send({ type: 'leave' })}><Icon name="leave" size={20}/>Leave</button>
        : game?.name && <span class="text-btn saved-name">{game.name}</span>}
      <button class="text-btn help" onClick={() => help.current?.showModal()}><Icon name="help" size={21}/>How to play</button>
    </header>

    {!room ? <Home name={game?.name} send={send} busy={busy}/> :
      room.track ? <Listening key={room.number} room={room} send={send} offset={offset}/> :
      <Room room={room} send={send} busy={busy} inviteOrigin={game.inviteOrigin} settings={settings} change={change}/>}
    {error && <p role="alert" class="error">{error}</p>}

    <dialog ref={help} aria-labelledby="help-title" onClick={e => { if (e.target === e.currentTarget) help.current?.close() }}>
      <article>
        <button class="icon close" aria-label="Close" onClick={() => help.current?.close()}><Icon name="close"/></button>
        <h2 id="help-title">How to play</h2>
        <ol>
          <li>Enter your name and share the room code with at least two friends.</li>
          <li>Put on headphones. The host starts the music for everyone. One person hears a different song.</li>
          <li>Give clues without naming the song. Vote for the imposter. They escape on a tie.</li>
        </ol>
        <details>
          <summary>Privacy</summary>
          <p>Players see your name and both songs after voting. Liked Songs draws from the host broadcaster’s 50 most recent likes.</p>
          <p>Music plays through two local Spotify broadcasters on this server. No player needs a Spotify account.</p>
          <p>Your browser keeps a name cookie for 30 days. Leave the room to free your seat.</p>
        </details>
      </article>
    </dialog>
  </>
}

function App() {
  return pairing ? <PairPage/> : <GameApp/>
}

render(<App/>, document.getElementById('game')!)
