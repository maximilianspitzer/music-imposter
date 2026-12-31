import { networkInterfaces } from 'node:os'

const virtualInterface = /^(docker|br-|veth|virbr|vmbr|tailscale|zt|lo)/i

export function lanAddresses(): { name: string; address: string }[] {
  const found: { name: string; address: string }[] = []
  for (const [name, infos] of Object.entries(networkInterfaces())) {
    if (virtualInterface.test(name)) continue
    for (const info of infos ?? []) {
      if (info.family !== 'IPv4' || info.internal || info.address.startsWith('169.254.')) continue
      found.push({ name, address: info.address })
    }
  }
  return found
}

function isLoopback(hostname: string) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
}

/**
 * What players should see in an invite link. Uses PUBLIC_URL when configured,
 * otherwise the request's own host, except when the host is browsing via
 * loopback — then add the server's LAN address so phones can open the link.
 */
export function publicOrigin(req: Request, configured?: string): string {
  if (configured) return configured.replace(/\/+$/, '')
  const url = new URL(req.url)
  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const proto = forwardedProto || url.protocol.replace(':', '')
  const host = forwardedHost || req.headers.get('host') || url.host
  let hostname = host
  try { hostname = new URL(`${proto}://${host}`).hostname } catch {}
  if (isLoopback(hostname)) {
    const lan = lanAddresses()[0]?.address
    if (lan) {
      const hostPart = lan.includes(':') ? `[${lan}]` : lan
      return `${proto}://${hostPart}${url.port ? ':' + url.port : ''}`
    }
  }
  return `${proto}://${host}`
}

export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin')
  if (!origin) return false
  try {
    const originHost = new URL(origin).host
    const host = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
      req.headers.get('host') || new URL(req.url).host
    return originHost.toLowerCase() === host.toLowerCase()
  } catch {
    return false
  }
}
