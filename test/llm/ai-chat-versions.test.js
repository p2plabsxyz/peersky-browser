// Versions of a question the person edited (ai-chat versions.js): each keeps
// what came after it, one is on screen, and memory has only that one.

import { expect } from 'chai'
import fs from 'fs'
import { MAX_VERSIONS, cleanVersions, switched, versionText, withEdit } from '../../src/pages/p2p/ai-chat/versions.js'
import { mediaIn } from '../../src/llm/chat-store.js'

const page = () => fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
const answer = (content, extra = {}) => ({ role: 'assistant', content, ...extra })
const ask = (content, extra = {}) => ({ role: 'user', content, ...extra })

describe('AI Chat versions: editing a question', function () {
  it('keeps the words before an edit, and what came after them', function () {
    const first = { content: 'name a cat', after: [answer('Miso.'), ask('and a dog'), answer('Rex.')] }
    const once = withEdit(null, first)
    expect(once).to.deep.equal({ list: [first, null], at: 1 })
    expect(versionText(once)).to.equal('2/2')
    const second = { content: 'name a black cat', ts: '2026-12-20T10:00:00.000Z', after: [answer('Shadow.')] }
    const twice = withEdit(once, second)
    expect(twice).to.deep.equal({ list: [first, second, null], at: 2 })
    expect(versionText(twice)).to.equal('3/3')
  })

  it('keeps at most MAX_VERSIONS, the oldest going first', function () {
    let versions = null
    for (let i = 0; i < MAX_VERSIONS + 5; i++) versions = withEdit(versions, { content: `v${i}`, after: [] })
    expect(versions.list).to.have.length(MAX_VERSIONS)
    expect(versions.at).to.equal(MAX_VERSIONS - 1)
    // 26 versions written, the oldest 6 gone.
    expect(versions.list[0].content).to.equal('v6')
  })

  it('puts another version on screen and keeps the one it replaces', function () {
    const first = { content: 'name a cat', after: [answer('Miso.')] }
    const versions = withEdit(null, first)
    const shown = { content: 'name a black cat', after: [answer('Shadow.')] }
    const turn = switched(versions, 0, shown)
    expect(turn.next).to.equal(first)
    expect(turn.versions).to.deep.equal({ list: [null, shown], at: 0 })
    expect(versionText(turn.versions)).to.equal('1/2')
    expect(switched(versions, 1, shown)).to.equal(null)
    expect(switched(versions, 2, shown)).to.equal(null)
    expect(switched(versions, -1, shown)).to.equal(null)
    expect(switched(null, 0, shown)).to.equal(null)
  })

  it('reads kept versions back, and anything else as none', function () {
    const kept = [{ content: 'a', ts: '2026-12-20T10:00:00.000Z', after: [answer('b', { route: { model: 'm' } })], extra: 'x' }, null]
    expect(cleanVersions(kept)).to.deep.equal({ list: [{ content: 'a', ts: '2026-12-20T10:00:00.000Z', after: [answer('b', { route: { model: 'm' } })] }, null], at: 1 })
    expect(cleanVersions(JSON.parse(JSON.stringify(kept)))).to.not.equal(null)
    for (const bad of [undefined, null, 'x', [], [null], [null, null], [{ content: 'a', after: [] }, { content: 'b', after: [] }], [{ content: 1, after: [] }, null], [{ content: 'a' }, null], [{ content: 'a', after: [{ role: 'system', content: 'x' }] }, null], [{ content: 'a', after: ['x'] }, null], Array.from({ length: MAX_VERSIONS + 1 }, (_, i) => (i ? { content: 'a', after: [] } : null))]) {
      expect(cleanVersions(bad), JSON.stringify(bad)).to.equal(null)
    }
  })
})

describe('AI Chat versions: in the chat and in memory', function () {
  it('saves the versions with the question, and draws them again', function () {
    const source = page()
    expect(source).to.include('if (m._versions) rec.versions = m._versions.list;')
    expect(source).to.include('div._versions = cleanVersions(extra.versions);')
    expect(source).to.include("const back = actionButton('./assets/svg/chevron-left.svg', 'Previous version');")
    expect(source).to.include("const next = actionButton('./assets/svg/chevron-right.svg', 'Next version');")
  })

  it('keeps the old words as a version when a question is edited, out of memory', function () {
    const source = page()
    const edit = source.slice(source.indexOf('const edit = editAction('), source.indexOf('actions.appendChild(edit.button);'))
    expect(edit).to.include('div._versions = withEdit(div._versions, shownVersion(div, after));')
    expect(edit).to.include('forgetMessages([div, ...after]);')
    expect(edit.indexOf('shownVersion(div, after)')).to.be.below(edit.indexOf('setQuestion(bubble, newContent);'))
  })

  it('switches only between answers, and memory then has the version on screen', function () {
    const source = page()
    const show = source.slice(source.indexOf('async function showVersion('), source.indexOf('async function rememberChat('))
    expect(show).to.include("if (run) { say('Wait for the answer, or stop it, before you switch versions.'); return; }")
    // What memory had of the version leaving is dropped before it is redrawn,
    // and the one put back goes in at its own time.
    expect(show.indexOf('const forgotten = forgetMessages([div, ...after]);')).to.be.below(show.indexOf('after.forEach(m => m.remove());'))
    expect(show).to.include('await rememberChat([div, ...drawn], sessionId)')
    const remember = source.slice(source.indexOf('async function rememberChat('), source.indexOf('// The line above an answer'))
    expect(remember).to.include("await saveToMemory('user', bubbleText(q.querySelector('.msg-bubble')), sessionId, { files: (q._attached || []).map(f => f.name), ts: q._ts || ts });")
    expect(remember).to.include('if (!isAnswer(text)) continue;')
  })

  it('deletes the pictures and maps of every version with the chat', function () {
    const id = (n) => 'm' + String(n).padStart(23, '0')
    const messages = [
      ask('draw a cat', {
        files: [{ name: 'a.png', media: id(1) }],
        versions: [
          { content: 'draw a dog', after: [answer('Picture: a dog', { media: { id: id(2) } }), ask('again', { versions: [{ content: 'once more', after: [answer('map', { map: { id: id(3) } })] }, null] })] },
          null
        ]
      }),
      answer('Picture: a cat', { media: { id: id(4) } })
    ]
    expect([...mediaIn(messages)].sort()).to.deep.equal([id(1), id(2), id(3), id(4)].sort())
    expect([...mediaIn([ask('x', { versions: 'nope' })])]).to.deep.equal([])
  })
})
