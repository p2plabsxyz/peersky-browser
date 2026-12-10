// PeerSky's own question before something is changed or removed, in a
// dialog of the page, not the browser's confirm(), which came up as
// "peersky://settings says" over OK. AI Settings asks with it, and so do
// Settings, the extensions page and the P2P apps page. settings.html has the
// dialog (#ai-ask); a page without one gets the same, and its look from
// theme/ask.css (settings.css imports it).

/**
 * Asks before something that cannot be undone, or a download that may not
 * run. { title, text, yes, danger }: the question, what it means, and the
 * button that does it, red unless danger is false. Resolves true for that
 * button, and false for Cancel, Escape, or while another is open. Cancel has
 * the focus, so an Enter right away changes nothing.
 */
export function askFirst ({ title, text = '', yes, danger = true }) {
  const dialog = askDialog()
  if (dialog.open) return Promise.resolve(false)
  const $ = (id) => document.getElementById(id)
  const no = $('ai-ask-no')
  const ok = $('ai-ask-yes')
  $('ai-ask-title').textContent = title
  $('ai-ask-text').textContent = text
  ok.textContent = yes
  ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`
  return new Promise((resolve) => {
    let answer = false
    const onYes = () => { answer = true; dialog.close() }
    const onNo = () => dialog.close()
    ok.addEventListener('click', onYes)
    no.addEventListener('click', onNo)
    dialog.addEventListener('close', () => {
      ok.removeEventListener('click', onYes)
      no.removeEventListener('click', onNo)
      resolve(answer)
    }, { once: true })
    dialog.showModal()
    no.focus()
  })
}

// The page's dialog, made as settings.html has it when the page has none.
function askDialog () {
  const found = document.getElementById('ai-ask')
  if (found) return found
  const make = (tag, props = {}) => Object.assign(document.createElement(tag), props)
  const dialog = make('dialog', { id: 'ai-ask', className: 'aim-dialog' })
  dialog.setAttribute('aria-labelledby', 'ai-ask-title')
  dialog.setAttribute('aria-describedby', 'ai-ask-text')
  const head = make('div', { className: 'aim-dialog-head' })
  head.append(make('div', { id: 'ai-ask-title', className: 'aim-dialog-title' }))
  const buttons = make('div', { className: 'aim-dialog-buttons' })
  buttons.append(
    make('button', { type: 'button', id: 'ai-ask-no', className: 'btn btn-secondary', textContent: 'Cancel' }),
    make('button', { type: 'button', id: 'ai-ask-yes', className: 'btn btn-danger' })
  )
  const body = make('div', { className: 'aim-dialog-body' })
  body.append(make('p', { id: 'ai-ask-text', className: 'aim-note' }), buttons)
  dialog.append(head, body)
  document.body.append(dialog)
  return dialog
}
