// The color themes that a community can have. Their colors are in themes.css, and the rules for who can
// change it in lib/rules.js. Crimson is not one of them, since Dawley's own pages have it.

export const THEMES = { harbor: 'Harbor', pine: 'Pine', clay: 'Clay', iris: 'Iris', lagoon: 'Lagoon', marigold: 'Marigold', plum: 'Plum', sky: 'Sky', graphite: 'Graphite' }

// Until somebody chooses one, a community has the theme that its key leads to, the same on every device.
export function themeOf({ theme, key }) {
  const ids = Object.keys(THEMES)
  return Object.hasOwn(THEMES, theme || '') ? theme : ids[parseInt(key.slice(0, 8), 16) % ids.length]
}
