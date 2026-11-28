// AI Chat's Export PDF that made no PDF did nothing the person could see: a
// chat too big for it, a folder that could not be written to, a print that
// failed. PeerSky says which (src/pages/p2p/p2pmd/pdf-export-ipc.js), and AI
// Chat tells the person in the line above the message box.

import { expect } from 'chai'
import fs from 'node:fs'
import { pdfExportProblem } from '../../src/pages/p2p/ai-chat/pdf-export-problem.js'
import { pdfExportProblem as noteProblem } from '../../src/pages/p2p/p2pmd/pdf-export-problem.js'

const read = (file) => fs.readFileSync(new URL(`../../src/pages/p2p/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

describe('AI Chat: Export PDF that makes no PDF', function () {
  it('says nothing when the PDF was saved or the Save dialog was closed', function () {
    for (const result of [{ canceled: false, filePath: '/home/me/chat.pdf' }, { canceled: true }, {}, null, undefined]) {
      expect(pdfExportProblem(result), JSON.stringify(result)).to.equal('')
    }
  })

  it('says why, in plain words', function () {
    expect(pdfExportProblem({ canceled: false, error: 'too-large' })).to.equal('This chat is too big to export as a PDF.')
    expect(pdfExportProblem({ canceled: false, error: 'not-saved' })).to.equal('The PDF could not be saved there. Try again and pick another folder.')
    expect(pdfExportProblem({ canceled: false, error: 'failed' })).to.equal('The PDF could not be made. Try again.')
    // A reason it has not heard of is still a failure the person is told of.
    expect(pdfExportProblem({ error: 'something-new' })).to.equal('The PDF could not be made. Try again.')
  })

  it('says a PDF was saved without the pictures that never came, as P2PMD does', function () {
    const saved = { canceled: false, filePath: '/home/me/chat.pdf', incomplete: true }
    expect(pdfExportProblem(saved)).to.equal('The PDF was saved without the pictures that took too long to load.')
    expect(noteProblem(saved)).to.equal(pdfExportProblem(saved))
  })

  it('knows every reason PeerSky gives, as P2PMD does', function () {
    const reasons = [...read('p2pmd/pdf-export-ipc.js').matchAll(/^export const [A-Z_]+ = "([a-z-]+)";$/gm)].map((match) => match[1])
    expect(reasons).to.deep.equal(['too-large', 'failed', 'not-saved'])
    for (const tell of [pdfExportProblem, noteProblem]) {
      expect(new Set(reasons.map((error) => tell({ error }))).size).to.equal(3)
    }
    expect(noteProblem({ error: 'too-large' })).to.match(/^This note is too big to export as a PDF\./)
  })

  it('waits for the answer and shows the reason above the message box, a failed call included', function () {
    const page = read('ai-chat/llm-chat.js')
    const start = page.indexOf("document.getElementById('pdf-btn').addEventListener('click'")
    const click = page.slice(start, page.indexOf('const blob = new Blob([html]', start))
    expect(click).to.match(/result = await window\.peersky\.printToPdf\(html, fileName\);/)
    expect(click).to.match(/\} catch \{\s+result = \{ error: 'failed' \};\s+\}/)
    expect(click).to.match(/const problem = pdfExportProblem\(result\);\s+if \(problem\) say\(problem, \{ long: true \}\);/)
    expect(page).to.include("import { pdfExportProblem } from './pdf-export-problem.js';")
  })
})
