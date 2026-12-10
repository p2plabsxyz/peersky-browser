// Whether AI is on in Settings > AI / LLMs, for code that needs only that and
// cannot import the settings themselves. settings-manager.js sets it as the
// settings load and each time the switch moves (alignAi).
let on = true

export function aiIsOn () {
  return on
}

export function setAiOn (value) {
  on = value === true
}
