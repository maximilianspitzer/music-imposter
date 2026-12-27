export const SOURCES = {
  mix: 'Genre mix',
  metal: 'Classical vs. metal',
  techno: 'Jazz vs. techno',
  dubstep: 'Country vs. dubstep',
  reggae: 'Opera vs. reggae',
  punk: 'Folk vs. punk',
  liked: 'Liked Songs',
} as const

export type Source = keyof typeof SOURCES

export function isSource(value: unknown): value is Source {
  return typeof value === 'string' && Object.hasOwn(SOURCES, value)
}
