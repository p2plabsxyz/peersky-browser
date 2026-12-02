// The Local AI bar, as on the phone's home screen: a question typed here opens
// AI Chat in this tab, which asks it with web search on (src/llm/home-ask.js).
// The robot at its start opens AI Chat with nothing asked. Shown only while
// AI is on and Settings > Appearance has it on.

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

    const send = document.createElement('button')
    send.className = 'ai-home-bar__send'
    send.type = 'submit'
    send.title = 'Send'
    send.setAttribute('aria-label', 'Send')
    send.hidden = true

    form.append(robot, input, send)
    input.addEventListener('input', () => { send.hidden = input.value.trim() === '' })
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

  async ask () {
    const question = this.input.value.trim()
    if (!question || this.asking) return
    this.asking = true
    try {
      if (await window.electronAPI.askAI(question)) {
        this.input.value = ''
        this.send.hidden = true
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
