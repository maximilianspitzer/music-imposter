export const COOKIE_NAME = 'imposter_player'

export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() === name) {
      try { return decodeURIComponent(part.slice(index + 1).trim()) } catch { return }
    }
  }
}
