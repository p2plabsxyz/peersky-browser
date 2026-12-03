// The Peer Stat Display's setting (statDisplay): its defaults and the check
// every saved or sent value goes through. Kept apart from settings-manager.js
// so tests can load it without Electron.

export const STAT_SCREENS = Object.freeze(['birds', 'peerchat', 'ai', 'music', 'transfers', 'clock'])
// The sets Settings offers, besides choosing screens one by one.
export const STAT_SETS = Object.freeze({
  all: STAT_SCREENS,
  clock: Object.freeze(['clock']),
  birds: Object.freeze(['birds']),
  messages: Object.freeze(['peerchat']),
  ai: Object.freeze(['ai']),
  music: Object.freeze(['music']),
  transfers: Object.freeze(['transfers'])
})
export const STAT_DISPLAY_DEFAULTS = Object.freeze({
  enabled: false,
  // '' until the person picks a display, and nothing runs until then:
  // 'board:<id>' for a PeerSky board on USB (its USB serial number, or its
  // port where it has none), or 'screen:<id>' for a monitor.
  target: '',
  screens: 'all',
  custom: STAT_SCREENS,
  // PeerChat message text on a screen others can see. Off: who wrote, and
  // in which room.
  previews: false
})
// A board's id as findBoards (board.js) gives it.
export const BOARD_ID = /^[\w:./-]{1,100}$/
const TARGET = /^(board:[\w:./-]{1,100}|screen:\d{1,15})?$/
const KEYS = Object.keys(STAT_DISPLAY_DEFAULTS)

function validCustom (list) {
  return Array.isArray(list) && list.length > 0 && list.length <= STAT_SCREENS.length &&
    list.every((name) => STAT_SCREENS.includes(name)) && new Set(list).size === list.length
}

export function validateStatDisplay (value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if (!Object.keys(value).every((key) => KEYS.includes(key))) return false
  return typeof value.enabled === 'boolean' &&
    typeof value.target === 'string' && TARGET.test(value.target) &&
    (value.screens === 'custom' || Object.hasOwn(STAT_SETS, value.screens)) &&
    validCustom(value.custom) &&
    typeof value.previews === 'boolean'
}

// The setting as saved, with anything missing or broken back to its default.
export function mergeStatDisplay (value) {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const d = STAT_DISPLAY_DEFAULTS
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : d.enabled,
    target: typeof v.target === 'string' && TARGET.test(v.target) ? v.target : d.target,
    screens: v.screens === 'custom' || Object.hasOwn(STAT_SETS, v.screens) ? v.screens : d.screens,
    custom: validCustom(v.custom) ? [...v.custom] : [...d.custom],
    previews: typeof v.previews === 'boolean' ? v.previews : d.previews
  }
}

// The board or the monitor a target names, '' for the other kind.
export function boardOf (target) {
  return typeof target === 'string' && target.startsWith('board:') ? target.slice(6) : ''
}

export function screenOf (target) {
  return typeof target === 'string' && target.startsWith('screen:') ? target.slice(7) : ''
}

// The screens chosen, always in the same order. With AI off the AI mesh
// screen is not one of them, whatever was chosen.
export function chosenScreens (setting, { ai = true } = {}) {
  const s = mergeStatDisplay(setting)
  const names = s.screens === 'custom' ? s.custom : STAT_SETS[s.screens]
  return STAT_SCREENS.filter((name) => names.includes(name) && (ai || name !== 'ai'))
}
