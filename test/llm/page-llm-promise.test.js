// window.llm.chat() and complete() are awaited, iterated, or used as a
// promise. Their then() returned nothing, so .then().catch() threw, there
// was no .catch() or .finally(), and each then() asked the model again.
import { expect } from 'chai'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'

// The preload as a tab runs it, with Electron and the page stood in for:
// the window.llm script it adds to the page.
async function llmScript (href) {
  const source = await readFile(new URL('../../src/pages/unified-preload.js', import.meta.url), 'utf8')
  const executed = []
  const classList = { add () {}, remove () {} }
  const document = {
    readyState: 'loading',
    head: { appendChild () {}, insertBefore () {}, firstChild: null },
    body: { classList, style: {}, appendChild () {} },
    documentElement: { setAttribute () {}, dataset: {} },
    styleSheets: [],
    createElement: (tag) => ({ tagName: tag.toUpperCase(), textContent: '', style: {}, classList }),
    addEventListener () {},
    querySelector: () => null,
    getElementById: () => null,
    getElementsByTagName: () => [document.head]
  }
  const electron = {
    contextBridge: { exposeInMainWorld () {} },
    ipcRenderer: { invoke: async () => null, send () {}, sendSync: () => null, on () {}, removeListener () {} },
    webUtils: { getPathForFile: () => '' },
    webFrame: { getZoomFactor: () => 1, executeJavaScript: async (code) => { executed.push(code) } }
  }
  const require = (name) => {
    if (name === 'electron') return electron
    throw new Error(`the preload asked for ${name}`)
  }
  const quiet = { log () {}, warn () {}, error () {} }
  const window = { location: new URL(href), addEventListener () {} }
  const run = new Function('require', 'window', 'document', 'process', 'navigator', 'console', source) // eslint-disable-line no-new-func
  run(require, window, document, { versions: { electron: '43' }, platform: 'darwin', env: {} }, { userAgent: 'test' }, quiet)
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(executed, href).to.have.length(1)
  return executed[0]
}

// The page's window.llm, over a bridge that answers or fails as told.
function pageLlm (script, { fail = false } = {}) {
  const calls = []
  const answer = (kind, args) => {
    calls.push(kind)
    return fail ? Promise.reject(new Error('LLM API is disabled')) : Promise.resolve({ role: 'assistant', content: `${kind} answer` })
  }
  const window = {
    _llmBridge: {
      isSupported: async () => true,
      chat: (args) => answer('chat', args),
      complete: (args) => answer('complete', args),
      chatStream: async () => { calls.push('chatStream'); return 1 },
      completeStream: async () => { calls.push('completeStream'); return 2 },
      iteratorNext: async () => ({ done: true }),
      iteratorReturn: async () => {}
    }
  }
  vm.runInNewContext(script, { window, console: { log () {} } })
  return { llm: window.llm, calls }
}

describe('window.llm as a promise', function () {
  for (const href of ['peersky://p2p/p2pmd/', 'http://localhost:8080/']) {
    it(`chains then, catch and finally, and asks once, on ${href}`, async function () {
      const script = await llmScript(href)
      for (const kind of ['chat', 'complete']) {
        const ask = (llm) => kind === 'chat' ? llm.chat({ messages: [{ role: 'user', content: 'Hi' }] }) : llm.complete('Hi')
        const { llm, calls } = pageLlm(script)
        const asked = ask(llm)
        const content = await asked.then((message) => message.content).catch(() => 'failed')
        expect(content).to.equal(`${kind} answer`)
        let done = false
        expect((await asked.finally(() => { done = true })).content).to.equal(`${kind} answer`)
        expect(done).to.equal(true)
        // Awaited, as the docs show it.
        expect((await asked).content).to.equal(`${kind} answer`)
        expect(calls).to.deep.equal([kind])

        // A refusal reaches catch, and a then without onReject passes it on.
        const failing = pageLlm(script, { fail: true })
        const caught = await ask(failing.llm).then((message) => message.content).catch((error) => error.message)
        expect(caught).to.equal('LLM API is disabled')
        expect(await ask(failing.llm).catch((error) => error.message)).to.equal('LLM API is disabled')

        // Streaming still asks for a stream, not the promise's answer.
        const streamed = pageLlm(script)
        for await (const chunk of ask(streamed.llm)) expect(chunk).to.equal(undefined)
        expect(streamed.calls).to.deep.equal([`${kind}Stream`])
      }
    })
  }
})
