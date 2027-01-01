// The color themes that a community can have, with the one for those that did not choose first. Their
// colors are in themes.css, and the rules for who can change it in lib/rules.js.

export const DEFAULT = 'dawley' // also on Dawley's own pages
export const THEMES = { [DEFAULT]: 'Dawley', harbor: 'Harbor', pine: 'Pine', clay: 'Clay', iris: 'Iris', lagoon: 'Lagoon', marigold: 'Marigold', plum: 'Plum', sky: 'Sky' }

// A later version can have themes that this one does not know.
export const themeOf = ({ theme }) => (Object.hasOwn(THEMES, theme || '') ? theme : DEFAULT)
