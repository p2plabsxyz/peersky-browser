// The Local AI bar, as on the phone's home screen: a question typed here opens
// AI Chat in this tab, which asks it with web search on (src/llm/home-ask.js).
// The robot at its start opens AI Chat with nothing asked. Shown only while
// AI is on and Settings > Appearance has it on. Keyboard first: "/" anywhere
// on the page starts a question, Enter asks it, Esc clears it and a second
// Esc leaves the bar.

const AI_CHAT_URL = 'peersky://p2p/ai-chat/'
// As much as the phone's bar takes (AI_MAX_PROMPT_CHARS).
const MAX_CHARS = 32000

class AiHomeBar extends HTMLElement {
  connectedCallback () {
    if (this.form) return
    this.wanted = false
    this.asking = false
    this.hidden = true

    const form = document.createElement('form')
    form.className = 'ai-home-bar'
    form.setAttribute('role', 'search')

    const robot = document.createElement('a')
    robot.className = 'ai-home-bar__robot'
    robot.href = AI_CHAT_URL
    robot.title = 'Open Local AI Chat'
    robot.setAttribute('aria-label', 'Open Local AI Chat')

    const input = document.createElement('input')
    input.className = 'ai-home-bar__input'
    input.type = 'text'
    input.maxLength = MAX_CHARS
    input.autocomplete = 'off'
    input.placeholder = 'Search or chat with local AI'
    input.setAttribute('aria-label', 'Search or chat with local AI')
    input.setAttribute('aria-keyshortcuts', '/')

    const send = document.createElement('button')
    send.className = 'ai-home-bar__send'
    send.type = 'submit'
    send.title = 'Send'
    send.setAttribute('aria-label', 'Send')
    send.hidden = true

    form.append(robot, input, send)
    input.addEventListener('input', () => { send.hidden = input.value.trim() === '' })
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return
      if (input.value) this.clear()
      else input.blur()
    })
    // The whole bar takes a click, not only its words.
    form.addEventListener('mousedown', (event) => {
      if (event.target !== form) return
      event.preventDefault()
      input.focus()
    })
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      this.ask()
    })
    this.form = form
    this.input = input
    this.send = send
    this.append(form)

    window.electronAPI?.onShowAiBarChanged?.((on) => {
      this.wanted = on !== false
      this.update()
    })
    document.addEventListener('peersky-ai-change', () => this.update())
    document.addEventListener('keydown', (event) => this.focusOnSlash(event))
    this.load()
  }

  async load () {
    try {
      this.wanted = await window.electronAPI.settings.get('showAiBar') !== false
    } catch {
      this.wanted = true
    }
    this.update()
  }

  update () {
    this.hidden = !this.wanted || document.documentElement.dataset.peerskyAi === 'off'
  }

  focusOnSlash (event) {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || this.hidden) return
    const target = event.target
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return
    event.preventDefault()
    this.input.focus()
  }

  clear () {
    this.input.value = ''
    this.send.hidden = true
  }

  async ask () {
    const question = this.input.value.trim()
    if (!question || this.asking) return
    this.asking = true
    try {
      if (await window.electronAPI.askAI(question)) {
        this.clear()
        window.location.href = AI_CHAT_URL
      }
    } catch (error) {
      console.error('Local AI bar: the question did not go to AI Chat:', error)
    } finally {
      this.asking = false
    }
  }
}

window.customElements.define('ai-home-bar', AiHomeBar)
