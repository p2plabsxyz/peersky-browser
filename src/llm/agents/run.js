// One message to an agent, from the person's words to its answer.
//
// The SDK's runAgent is the loop (a model's turn, the tools it calls, their
// results back to it). This file gives it what PeerSky has: the agent as it
// is kept, its tools over this computer's notes, drives, tabs and web
// fetcher, the bridge to the AI mesh in its worker, and the person, who is
// asked before anything changes. It keeps the chat and the run's state
// sealed as it goes, so a run can go on after PeerSky closes.
//
// What holds here, whatever a model says and whatever a page it read says:
//
// - A write runs only after the person allowed that very change. confirm
//   below resolves true in one place: answer(), with the run's own id and
//   the id of the ask that is waiting. A stop, a page that went away, AI
//   turned off and anything else is a no. No timer answers.
// - A turn never runs on a stranger's device. runAgent asks for it that way
//   and ends the run when the route does not say so (ERR_NOT_AGENT_ROUTE).
//   Nothing here reads or repairs a route.
// - "Only this device" is asked of the mesh with `local`, and a turn that
//   ran elsewhere ends the run.
//
// No Electron here: everything it reaches is passed in, so the tests run it
// as it is (test/llm/agent-run.test.js).

import { runAgent, agentTools, agentSystem, againChat, AGAIN_NOTE, ownNotesRule, madeNote, stepText } from '@p2plabs/peer-llm/agent'
import { modelName } from '@p2plabs/peer-llm/model-name'
import { withoutCitations } from '@p2plabs/peer-llm/citations'
import { stepLine } from '../../pages/p2p/ai-chat/agents.js'
import { AGENT_SITE_RULES, SITE_MAX_TOKENS, asksForSite } from '../../pages/p2p/ai-chat/site.js'

export const RUN_LIMITS = Object.freeze({
  // The person's message, in characters.
  text: 16000,
  // Tool calls for one message.
  steps: 8,
  // Tokens of one turn's answer.
  answerTokens: 2048,
  // A chat's title, from its first message.
  title: 60,
  // A PDF a link points to: how long AI Chat's reader may take with it,
  // and the most text taken from it. Its bytes are bounded by the fetcher.
  pdfMs: 100_000,
  pdfChars: 4 * 1024 * 1024,
  // How long one thing an agent knows may take to read before a run.
  knowMs: 6000,
  // The model's messages kept for one chat. Older turns go first.
  history: 120
})

// What a run that could not start or go on says, in AI Chat's words.
export const WORDS = Object.freeze({
  noModel: 'No model in your mesh can use tools. Add a bigger one in Settings.',
  noModelHere: 'This device has no model that can use tools.',
  // No model at all yet: no mesh, and none on this computer.
  noModelYet: 'There is no model on your devices yet. Get one in Settings.',
  notOwn: 'This agent stopped: the answer was not kept on your own devices.',
  notHere: 'This agent runs on this device only, and this device could not run it now.',
  busy: 'This chat is still working. Wait for it, or stop it.',
  noAgent: 'This agent is gone.',
  noRun: 'There is nothing to go on from.',
  noAgain: 'That message cannot be asked again.',
  empty: 'Write a message first.'
})

function fail (message, code) {
  return Object.assign(new Error(message), { code })
}

function plain (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cutWords (text, max) {
  const line = String(text || '').replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

// A step as the page shows and keeps it: what kind, how far, and the parts
// of its sentence (the SDK's stepText). Not what a tool read.
export function pageStep (step) {
  const out = { id: String(step.id).slice(0, 128), n: step.n, ...stepText(step) }
  // Whether a write makes a note, adds to one or replaces it, once known.
  const mode = step.preview?.kind === 'note' ? step.preview.mode : null
  if (mode === 'create' || mode === 'append' || mode === 'replace') out.mode = mode
  if (step.again === true) out.again = true
  if (step.error?.code) out.error = String(step.error.code).slice(0, 64)
  return out
}

// The model an agent runs on, named as AI Chat and PeerSky on the phone
// name it (@p2plabs/peer-llm/model-name): "Qwen3.5 4B", not its file's name.
export function pickedName (picked) {
  return String(modelName({ id: picked?.model, name: picked?.name }) || picked?.alias || '').slice(0, 120)
}

// Where a turn runs, as AI Chat labels an answer (its route.js cleanRoute):
// the model and the devices by name, never a device's key.
function pageRoute (route, model) {
  const names = (list) => (Array.isArray(list) ? list : []).slice(0, 16).map((s) => String((typeof s === 'string' ? s : s?.name) || '').slice(0, 64))
  return {
    mode: route.mode === 'pipeline' ? 'pipeline' : 'delegate',
    executorName: String(route.executorName || '').slice(0, 64),
    local: route.local === true,
    stages: names(route.stages),
    model: String(model || '').slice(0, 120)
  }
}

// What the person is asked: the SDK's preview, as it is. The text of a note
// is whole; an address is whole.
function pageAsk (ask) {
  return { id: String(ask.id).slice(0, 128), tool: ask.tool, again: ask.again === true, preview: ask.preview }
}

/**
 * The model's messages a new message goes on from, out of a run that never
 * ended: everything up to the last turn whose tool calls all have results.
 * A call left without a result is dropped with its turn, so nothing runs
 * that the person did not just ask for.
 */
export function settled (messages) {
  const list = Array.isArray(messages) ? messages.filter(plain) : []
  let end = list.length
  while (end > 0 && list[end - 1].role === 'tool') end--
  const turn = list[end - 1]
  if (turn && turn.role === 'assistant' && Array.isArray(turn.tool_calls) && turn.tool_calls.length) {
    const answered = new Set(list.slice(end).map((m) => m.tool_call_id))
    if (!turn.tool_calls.every((c) => answered.has(c?.id))) return list.slice(0, end - 1)
  }
  return list
}

// A chat whose last answer was cut off before its first step was kept: its
// question was kept as it was sent, and nothing else of the run.
function cutAtStart (chat) {
  const last = chat?.messages?.at(-1)
  return !chat?.run && last?.role === 'assistant' && last.stopped === 'run' &&
    !(Array.isArray(last.steps) && last.steps.length) && chat.messages.at(-2)?.role === 'user'
}

/**
 * Whether a kept chat can go on (Go on): a run that did not end, or a
 * question cut off before anything of its run was kept, which is asked again.
 */
export function canGoOn (chat) {
  return (!!chat?.run && chat.run.done !== true) || cutAtStart(chat)
}

/**
 * One line of an exchange for the agent's own memory: what was asked, what
 * it did (its steps that were done, in AI Chat's words) and how it
 * answered, without the answer's web citations ([4], (Source: [4])), which
 * would point a later chat at sources it never had. null for an exchange
 * whose last step failed: what it said of a page it could not read or a
 * note it could not save is not worth keeping, and a small model repeats
 * it the next time the same is asked.
 */
export function memoryLine (question, answer, date, steps = []) {
  return exchangeLine(question, withoutCitations(String(answer ?? '')), date, steps)
}

// The line, of the answer as it is given.
function exchangeLine (question, answer, date, steps) {
  const list = Array.isArray(steps) ? steps : []
  const last = list.at(-1)
  if (last?.status === 'failed' || last?.status === 'refused') return null
  const day = date.toISOString().slice(0, 10)
  const did = list.filter((s) => s?.status === 'done').map((s) => stepLine(s)).join(', ')
  return `${day}: the person asked "${cutWords(question, 90)}". ${did ? `You did: ${cutWords(did, 90)}. ` : ''}You answered "${cutWords(answer, 90)}"`.slice(0, 300)
}

// The exchanges of a chat from `from` on, each question with its answer,
// as they leave it on Retry or an edit.
function exchanges (messages, from) {
  const out = []
  for (let i = from; i < messages.length; i++) {
    const m = messages[i]
    if (m?.role === 'user') out.push({ question: String(m.content || ''), answer: '', steps: [] })
    else if (m?.role === 'assistant' && out.length) Object.assign(out.at(-1), { answer: String(m.content || ''), steps: Array.isArray(m.steps) ? m.steps : [] })
  }
  return out
}

// A saved run of a message asked again by Retry.
function askedAgain (state) {
  return Array.isArray(state?.messages) && state.messages.some((m) => m?.role === 'user' && typeof m.content === 'string' && m.content.startsWith(AGAIN_NOTE))
}

class Queue {
  constructor () {
    this.items = []
    this.waiter = null
  }

  push (item) {
    if (this.waiter) {
      const w = this.waiter
      this.waiter = null
      w(item)
    } else this.items.push(item)
  }

  next () {
    if (this.items.length) return Promise.resolve(this.items.shift())
    return new Promise((resolve) => { this.waiter = resolve })
  }
}

/**
 * @param {object} deps
 * @param {object} deps.store src/llm/agents/store.js.
 * @param {Function} deps.chat The bridge to the mesh: an async generator
 *   `(request, { signal })` (src/llm/mesh.js aiMeshAgentChat).
 * @param {(agent: object) => Promise<object>} deps.pickModel The SDK's
 *   agentModel, asked where the mesh is.
 * @param {() => Promise<{ fetchText: Function }>} [deps.web]
 * @param {object} [deps.notes] src/llm/agents/notes.js.
 * @param {object} [deps.drives] src/llm/agents/drives.js.
 * @param {(error: any) => Error} [deps.friendly] The mesh's errors in
 *   PeerSky's words (src/llm/index.js friendlyMeshError).
 * @param {() => number} [deps.contextLength]
 * @param {object} [deps.memory] The person's own memory (src/llm/memory.js),
 *   for an agent with "Use what PeerSky remembers about me" on:
 *   recall({ question, chatId }) -> { lines, devices } and keep({ agentId,
 *   chatId, question, answer, model }), and drop({ agentId, chatId, entries })
 *   for what Retry or an edit replaced.
 */
export function createAgentRunner ({ store, chat, pickModel, web = null, notes = null, drives = null, readLink = null, friendly = (e) => e, contextLength = () => 8192, timeout = undefined, memory: personal = null, now = () => Date.now() }) {
  // Runs on their way: id -> { agentId, chatId, controller, ask }.
  const runs = new Map()
  let nextRun = 1
  // Pages read for "what it knows", kept a little while: a link in an
  // agent's list is read for every message.
  const pages = new Map()

  const busy = (agentId, chatId) => [...runs.values()].some((r) => r.agentId === agentId && r.chatId === chatId)

  // What Retry or an edit replaced goes from what the agent remembers and
  // from the person's own memory, so neither keeps an answer taken back.
  async function forgetExchanges (agentId, chatId, list) {
    const done = list.filter((e) => e.question.trim() && e.answer.trim())
    if (!done.length) return
    const day = new Date(0)
    // And a line kept before the answer's citations were left out of it.
    const lines = done.flatMap((e) => [memoryLine(e.question, e.answer, day, e.steps), exchangeLine(e.question, e.answer, day, e.steps)]).filter(Boolean)
    if (lines.length) await store.forgetLines(agentId, chatId, lines).catch(() => {})
    if (personal?.drop) await personal.drop({ agentId, chatId, entries: done.flatMap((e) => [{ role: 'user', content: e.question }, { role: 'assistant', content: e.answer }]) }).catch(() => {})
  }

  // What an agent knows, each with its text when it could be read in time.
  async function knowledge (agent, fetchText, signal) {
    const read = async (item) => {
      if (item.kind === 'note' && notes) return (await notes.read(item.name, { signal }))?.text
      if (item.kind === 'file') return (await store.file(agent.id, item.id))?.text
      if (item.kind === 'drive' && drives && !item.path.endsWith('/')) return (await drives.read({ drive: item.drive, path: item.path }))?.text
      if (item.kind === 'link' && readLink && fetchText) {
        const kept = pages.get(item.url)
        if (kept && now() - kept.at < 10 * 60_000) return kept.text
        const page = await readLink(item.url, { fetchText, signal, maxChars: 6000, timeout: RUN_LIMITS.knowMs })
        const text = page?.ok && page.kind === 'text' ? page.text : undefined
        if (text) {
          if (pages.size > 64) pages.delete(pages.keys().next().value)
          pages.set(item.url, { at: now(), text })
        }
        return text
      }
      return undefined
    }
    return Promise.all(agent.knows.map(async (item) => {
      let timer
      const late = new Promise((resolve) => { timer = setTimeout(resolve, RUN_LIMITS.knowMs) })
      try {
        const text = await Promise.race([read(item).catch(() => undefined), late])
        return typeof text === 'string' && text ? { ...item, text } : item
      } finally {
        clearTimeout(timer)
      }
    }))
  }

  /**
   * Starts a run and gives its events: { id, events }. events is an async
   * iterator of what AI Chat shows: { start }, { turn }, { route },
   * { content }, { waiting }, { step }, { ask }, { retry }, { limit } and
   * last { done: { finish, content, steps, title, limit? } }, limit when it
   * stopped at its step limit. It throws what went wrong, in words for the
   * person.
   *
   * @param {object} options
   * @param {string} options.agentId
   * @param {string} options.chatId
   * @param {string} [options.text] The person's message.
   * @param {boolean} [options.resume] Go on from the chat's saved run.
   * @param {{ at: number, text?: string }} [options.again] Retry on the
   *   answer at `at` in the chat, or the question at `at` edited to `text`
   *   (the SDK's againChat). What came after it goes, and every write asks.
   * @param {boolean} [options.voice] Said in voice mode: the answer is read
   *   aloud, so it is told to answer in a few sentences of plain speech.
   * @param {(url: string) => Promise<void>} [options.openTab] Opens a tab
   *   in the window that asked.
   * @param {boolean} [options.pagePdf] The page that asked reads PDFs (AI
   *   Chat's own reader, the one it reads a link's PDF with): a PDF a link
   *   points to goes to it as a { pdf: { id, bytes } } event, and its text
   *   comes back through pdfText().
   * @param {AbortSignal} [options.signal]
   */
  function start ({ agentId, chatId, text = '', resume = false, again = null, voice = false, openTab = null, pagePdf = false, signal = null } = {}) {
    const id = nextRun++
    const controller = new AbortController()
    const me = { id, agentId, chatId, controller, ask: null, pdfs: new Map(), nextPdf: 1 }
    const queue = new Queue()
    const push = (event) => queue.push({ event })
    const onabort = () => controller.abort()
    if (signal?.aborted) controller.abort()
    else signal?.addEventListener('abort', onabort, { once: true })
    // A stop is a no to whatever waits for the person.
    controller.signal.addEventListener('abort', () => me.ask?.resolve(false), { once: true })

    // A PDF's text, read by the page that asked. No answer in time, a stop
    // or a page that could not read it gives '', and the tool says so.
    const readPdf = (bytes) => new Promise((resolve) => {
      if (controller.signal.aborted) return resolve('')
      const pdf = String(me.nextPdf++)
      const done = (words) => {
        clearTimeout(timer)
        me.pdfs.delete(pdf)
        resolve(typeof words === 'string' ? words.slice(0, RUN_LIMITS.pdfChars) : '')
      }
      const timer = setTimeout(done, RUN_LIMITS.pdfMs)
      me.pdfs.set(pdf, done)
      controller.signal.addEventListener('abort', () => done(''), { once: true })
      push({ pdf: { id: pdf, bytes } })
    })

    const confirm = (ask) => new Promise((resolve) => {
      if (controller.signal.aborted) return resolve(false)
      const entry = {
        id: String(ask.id),
        resolve: (allowed) => {
          if (me.ask === entry) me.ask = null
          resolve(allowed === true)
        }
      }
      me.ask = entry
      push({ ask: pageAsk(ask) })
    })

    const pump = (async () => {
      if (busy(agentId, chatId)) throw fail(WORDS.busy, 'ERR_BUSY')
      runs.set(id, me)
      const agent = await store.get(agentId)
      if (!agent) throw fail(WORDS.noAgent, 'ERR_NO_AGENT')
      const kept = await store.chat(agentId, chatId)
      const shown = kept?.messages ? kept.messages.slice() : []
      let base = kept?.model || []
      let state = null
      let question = ''
      // Retry or an edit: the question and what was found for it, in the
      // SDK's words (againChat), last in the model's chat.
      let tail = null
      // What PeerSky remembers about the person, here and on their other
      // devices, for an agent that may use it, and the devices it came from.
      let told = { lines: [], devices: [] }
      if (resume) {
        if (!canGoOn(kept)) throw fail(WORDS.noRun, 'ERR_NO_RUN')
        state = cutAtStart(kept) ? null : kept.run
        // The answer it was on is drawn again from the run's own steps, and
        // says whose memory it was given, as it did; one cut off before it
        // had any is asked again from its question.
        if (shown.at(-1)?.role === 'assistant' && shown.at(-1).stopped) {
          const was = shown.pop()
          if (state && Array.isArray(was.memoryFrom)) told = { lines: [], devices: was.memoryFrom.filter((d) => typeof d === 'string') }
        }
        question = String([...shown].reverse().find((m) => m.role === 'user')?.content || '')
      } else if (again) {
        const plan = kept && againChat(kept.run && kept.run.done !== true ? kept.run.messages : kept.model, kept.messages, again.at, typeof again.text === 'string' ? again.text.slice(0, RUN_LIMITS.text) : null)
        if (!plan) throw fail(WORDS.noAgain, 'ERR_BAD_REQUEST')
        // What it replaces leaves memory, as in AI Chat's own chats.
        await forgetExchanges(agentId, chatId, exchanges(shown, plan.from))
        shown.splice(plan.from)
        question = plan.question
        base = plan.before
        tail = plan.ask
        shown.push({ role: 'user', content: question })
      } else {
        question = typeof text === 'string' ? text.trim().slice(0, RUN_LIMITS.text) : ''
        if (!question) throw fail(WORDS.empty, 'ERR_BAD_REQUEST')
        // A run that never ended: the turns it finished stay in the chat
        // the model reads; the call it stopped on does not.
        if (kept?.run && kept.run.done !== true) base = settled(kept.run.messages)
        shown.push({ role: 'user', content: question })
      }
      // Asked for a site: how to write one, which AI Chat shows under the
      // answer (site.js), and room for all of it, as in AI Chat's own chats.
      const site = !voice && asksForSite(question)
      const title = kept?.title || cutWords(shown.find((m) => m.role === 'user')?.content || '', RUN_LIMITS.title)
      // The question is kept at once, before what can take a while (the
      // model, what the agent knows): AI Chat lists the chat now, and a page
      // closed or reloaded meanwhile still shows the question, with Go on.
      if (!state) await store.saveChat(agentId, chatId, { messages: [...shown, { role: 'assistant', steps: [], content: '', stopped: 'run' }], model: base, run: null }, { title })

      const picked = await pickModel(agent)
      if (!picked?.ok) {
        throw fail(picked?.reason === 'unknown-model'
          ? `The model ${cutWords(picked.asked, 80)} is not on your devices now. Choose another one in this agent's settings.`
          : picked?.none === true ? WORDS.noModelYet : agent.model.kind === 'device' ? WORDS.noModelHere : WORDS.noModel, 'ERR_NO_MODEL')
      }
      push({ start: { model: pickedName(picked), weak: picked.weak === true, local: picked.local === true } })

      const fetcher = web ? await web() : null
      // The notes it made in this run count as its own at once.
      const own = (name) => {
        if (!agent.ownNotes.includes(name)) agent.ownNotes.push(name)
        return store.addOwnNote(agentId, name)
      }
      const tools = agentTools({
        agent,
        web: fetcher ? { fetchText: fetcher.fetchText, ...(pagePdf ? { readPdf } : {}) } : null,
        notes,
        drives: drives ? { read: (target) => drives.read(target) } : null,
        files: { read: async ({ id: fileId }) => store.file(agentId, fileId) },
        tabs: openTab ? { open: (url) => openTab(url), schemes: ['hyper', 'ipfs', 'ipns'] } : null
      })

      const options = {
        tools,
        confirm,
        // Asked again, every write asks again, also when it goes on later:
        // what was allowed before is not done twice on its own. A name in
        // its list is not enough: the one note of that name must be one an
        // agent made (notes.js made), never one of the person's that has
        // the name now.
        mayRunUnasked: async (tool, args, preview) => !tail && !askedAgain(state) && ownNotesRule(agent)(tool, args, preview) && (await notes?.made?.(preview.name)) === true,
        model: picked.model,
        local: picked.local === true,
        maxSteps: RUN_LIMITS.steps,
        signal: controller.signal,
        contextLength: contextLength(),
        // As chats run: thinking off (the SDK measured agents as right and
        // twice as fast without it).
        body: { max_tokens: site ? SITE_MAX_TOKENS : RUN_LIMITS.answerTokens, temperature: 0.2, chat_template_kwargs: { enable_thinking: false } }
      }
      if (timeout) options.timeout = timeout
      if (state) options.resume = state
      else {
        const memory = agent.memory
          ? (await store.memory(agentId)).filter((l) => l.chat !== chatId).reverse().map((l) => l.text)
          : []
        if (agent.aboutMe && personal) told = await personal.recall({ question, chatId }).catch(() => told)
        if (told.devices?.length) push({ memory: { devices: told.devices.slice(0, 4).map((d) => String(d).slice(0, 64)) } })
        const system = agentSystem(agent, { knowledge: await knowledge(agent, fetcher?.fetchText, controller.signal), memory, remembered: told.lines, date: new Date(now()), voice }) + (site ? '\n\n' + AGENT_SITE_RULES : '')
        const history = base.filter((m) => m.role !== 'system').slice(-RUN_LIMITS.history)
        // A cut never starts on a tool's turn: its call would be missing.
        while (history.length && history[0].role !== 'user') history.shift()
        options.messages = [{ role: 'system', content: system }, ...history, ...(tail || [{ role: 'user', content: question }])]
      }

      // The answer on its way, as the chat keeps it: its steps so far.
      const steps = new Map()
      for (const s of state?.steps || []) steps.set(s.id, pageStep(s))
      let route = null
      const memoryFrom = told.devices?.length ? told.devices.slice(0, 4).map((d) => String(d).slice(0, 64)) : null
      const record = (extra) => ({ role: 'assistant', steps: [...steps.values()], ...(route && { route }), ...(memoryFrom && { memoryFrom }), ...extra })
      // While it runs, and when it stops short: the chat as it is, the
      // model's messages as they were before this message, and the run.
      const save = (run) => store.saveChat(agentId, chatId, { messages: [...shown, record({ content: '', stopped: 'run' })], model: base, run }, { title })

      // Kept before the first turn, so a run cut off at any point has
      // something to go on from.
      if (!state) await save({ v: 1, messages: options.messages, steps: [], started: [], turns: 0, usage: { prompt_tokens: 0, completion_tokens: 0 }, device: null, done: false })

      const loop = runAgent(chat, options)
      let last = state
      try {
        for (;;) {
          const { value, done } = await loop.next()
          if (done) {
            const answer = String(value.content || '')
            for (const s of value.steps) steps.set(s.id, pageStep(s))
            // Stopped at its limit: the page says it now as the chat keeps
            // it, by the limit. A call refused there is a step on the page
            // too, so counting steps could say one more.
            const limit = value.finish_reason === 'steps' ? { limit: RUN_LIMITS.steps } : {}
            const final = record({ content: answer, ...limit })
            await store.saveChat(agentId, chatId, { messages: [...shown, final], model: value.messages, run: null }, { title })
            const line = agent.memory && answer.trim() ? memoryLine(question, answer, new Date(now()), [...steps.values()]) : null
            if (line) await store.remember(agentId, line, chatId).catch(() => {})
            // And in the person's own memory, as a chat in AI Chat is.
            if (agent.aboutMe && personal && answer.trim()) await personal.keep({ agentId, chatId, question, answer, model: pickedName(picked) }).catch(() => {})
            return { finish: value.finish_reason, content: answer, steps: [...steps.values()], title, ...limit }
          }
          if (value.state) {
            last = value.state
            await save(last)
            continue
          }
          if (value.step) {
            const step = pageStep(value.step)
            steps.set(step.id, step)
            // A tool that broke in a way nobody planned for: said in the
            // log, by the tool and the error only, never what it read.
            if (value.step.status === 'failed' && value.step.error?.code === 'ERR_TOOL') console.warn(`An agent's ${String(value.step.tool).slice(0, 40)} failed: ${String(value.step.error.message || '').slice(0, 200)}`)
            push({ step })
            const made = madeNote(value.step)
            if (made) await own(made).catch(() => {})
            continue
          }
          if (value.turn) push({ turn: value.turn.n })
          if (value.route) {
            route = pageRoute(value.route, pickedName(picked))
            push({ route })
          }
          if (value.retry) push({ retry: { attempt: value.retry.attempt, of: value.retry.of } })
          if (value.limit) push({ limit: { steps: value.limit.steps } })
          if (value.waiting !== undefined) push({ waiting: value.waiting || false })
          if (value.recovered) push({ recovered: { device: String(value.recovered.toName || '').slice(0, 64) } })
          const words = value.delta?.content
          if (typeof words === 'string' && words) push({ content: words })
        }
      } catch (error) {
        // What it had done stays, with the run to go on from.
        const run = plain(error?.state) ? error.state : last
        if (run) await save(run).catch(() => {})
        throw error
      }
    })()

    pump.then((done) => queue.push({ done }), (error) => queue.push({ error })).finally(() => {
      signal?.removeEventListener('abort', onabort)
      me.ask?.resolve(false)
      runs.delete(id)
    })

    const events = (async function * () {
      try {
        for (;;) {
          const item = await queue.next()
          if (item.error) throw wordsFor(item.error)
          if (item.done) {
            yield { done: item.done }
            return
          }
          yield item.event
        }
      } finally {
        // The reader left: the run stops, and what waits for the person is a no.
        controller.abort()
      }
    })()
    return { id, events }
  }

  // An error as the person reads it.
  function wordsFor (error) {
    const code = error?.code
    if (code === 'ERR_ABORTED') return fail('Stopped', code)
    if (code === 'ERR_NOT_AGENT_ROUTE' || code === 'ERR_PUBLIC_ROUTE') return fail(WORDS.notOwn, code)
    if (code === 'ERR_NOT_LOCAL') return fail(WORDS.notHere, code)
    if (code === 'ERR_NO_ROUTE' && /No model to run|That model is not on this device/.test(error.message || '')) return fail(WORDS.noModel, code)
    if (['ERR_BUSY', 'ERR_NO_AGENT', 'ERR_NO_RUN', 'ERR_NO_MODEL', 'ERR_BAD_REQUEST', 'ERR_BAD_STATE'].includes(code)) return error
    const said = friendly(error)
    return fail(said?.message || 'The agent could not answer. Try again.', code || 'ERR_FAILED')
  }

  return {
    start,

    /**
     * The person's answer to what a run asks. True only for the run's own
     * id and the ask that waits right now, with `allow` exactly true. An
     * answer for anything else changes nothing and gives false.
     */
    answer (runId, askId, allow) {
      const run = runs.get(runId)
      if (!run || !run.ask || typeof askId !== 'string' || run.ask.id !== askId) return false
      run.ask.resolve(allow === true)
      return true
    },

    /**
     * The text AI Chat's page read from a PDF a run handed it, by the
     * run's id and the PDF's. Anything else changes nothing.
     */
    pdfText (runId, pdfId, words) {
      const done = runs.get(runId)?.pdfs.get(String(pdfId))
      if (!done) return false
      done(typeof words === 'string' ? words : '')
      return true
    },

    /** Stops every run of an agent, or of one of its chats: it was deleted. */
    stop (agentId, chatId = null) {
      for (const run of runs.values()) {
        if (run.agentId === agentId && (chatId === null || run.chatId === chatId)) run.controller.abort()
      }
    },

    /** Stops everything: AI went off. */
    stopAll () {
      for (const run of runs.values()) run.controller.abort()
    },

    /** Whether a chat has a run on its way. */
    running: (agentId, chatId) => busy(agentId, chatId)
  }
}
