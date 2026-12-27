import { betterAuth } from 'better-auth'
import { randomBytes } from 'node:crypto'

export function createAuth(origin: string, clientId: string, secret = randomBytes(32).toString('hex')) {
  return betterAuth({
    baseURL: origin,
    secret,
    session: {
      expiresIn: 8 * 60 * 60,
      cookieCache: { enabled: true, strategy: 'jwe', version: 'playback-v1', maxAge: 8 * 60 * 60 },
    },
    logger: { disabled: true },
    telemetry: { enabled: false },
    socialProviders: {
      spotify: {
        clientId,
        disableDefaultScope: true,
        // The Web Playback SDK uses streaming and the two profile scopes.
        scope: ['user-library-read', 'streaming', 'user-modify-playback-state', 'user-read-private', 'user-read-email'],
        mapProfileToUser(profile) {
          // Better Auth needs an email-shaped key. Use only the Spotify identifier.
          const identity = (profile as { account_id?: string }).account_id || profile.id
          return {
            email: Buffer.from(identity).toString('hex') + '@spotify.invalid',
            name: profile.display_name?.trim().slice(0, 40) || 'Player',
          }
        },
      },
    },
  })
}
