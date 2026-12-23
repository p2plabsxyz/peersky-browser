// Tab group colours, kept out of the DOM so tests can load them. A plain script
// before tab-bar.js, read from globalThis.TabGroupColors. A group has a theme
// shade, which follows the theme, or a colour of its own as #rrggbb.
(() => {
  const THEME_COLORS = [
    'var(--browser-theme-primary-highlight)',
    'var(--browser-theme-secondary-highlight)',
    'var(--peersky-nav-button-active)',
    'var(--peersky-nav-button-hover)',
    'var(--peersky-nav-button-inactive)'
  ]
  const OWN_COLOR = /^#[0-9a-f]{6}$/i

  // The colour as a group keeps it, or null for anything else.
  function groupColor (value) {
    if (THEME_COLORS.includes(value)) return value
    return typeof value === 'string' && OWN_COLOR.test(value) ? value.toLowerCase() : null
  }

  function isOwnColor (value) {
    return typeof value === 'string' && OWN_COLOR.test(value)
  }

  // What the strip paints a group with. A colour of its own keeps its hue and
  // is made only as light or dark as the theme needs for it to stand out from
  // the tabs (--tab-group-min-l and --tab-group-max-l, set per theme).
  function shownColor (value) {
    const color = groupColor(value) || THEME_COLORS[0]
    return isOwnColor(color)
      ? `oklch(from ${color} clamp(var(--tab-group-min-l, 0), l, var(--tab-group-max-l, 1)) c h)`
      : color
  }

  // A shade for a new group: the first one no group has yet, so groups made
  // one after another can be told apart.
  function nextColor (used) {
    const taken = new Set(used)
    return THEME_COLORS.find(color => !taken.has(color)) ||
      THEME_COLORS[Math.floor(Math.random() * THEME_COLORS.length)]
  }

  // A theme shade as the browser computes it, rgb(…), as #rrggbb, so the
  // colour picker can start from the colour a group has now.
  function toHex (computed) {
    const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(String(computed || ''))
    if (!rgb) return null
    return '#' + rgb.slice(1, 4).map(part => Math.min(255, Math.round(Number(part))).toString(16).padStart(2, '0')).join('')
  }

  globalThis.TabGroupColors = { THEME_COLORS, groupColor, isOwnColor, shownColor, nextColor, toHex }
})()
