import { expect } from 'chai'
import fs from 'node:fs'
import { asksPrivacy, keepsOwn, keptOwn, privacyFacts } from '../../src/pages/p2p/ai-chat/privacy.js'

// "How secure are you?" got "I do not store personal data indefinitely or
// share your information without your explicit consent", as if there were
// something to share. There is not: PeerSky collects nothing.
describe('AI Chat: questions about privacy and security', function () {
  it('knows a question about PeerSky, the AI or the person\'s data', function () {
    for (const q of ['How secure are you?', 'Do you share my data?', 'Is PeerSky private?', 'Who can see my chats?', 'Do you collect my data?', 'Is my data safe?',
      'Is this chat encrypted?', 'Does P2P Labs sell my information?', 'Where do my questions go?', 'Are you safe to use?', 'What is your privacy policy?', 'Do you keep my chats?']) {
      expect(asksPrivacy(q), q).to.equal(true)
    }
  })

  it('leaves other questions about safety, security or policies alone', function () {
    for (const q of ['How do I make my website secure?', 'Is it safe to eat raw eggs?', 'Explain how public-key encryption works, in simple words.',
      'Write a privacy policy for my bakery', 'Can you help me secure my server?', 'What is the capital of France?', '']) {
      expect(asksPrivacy(q), q).to.equal(false)
    }
  })

  it('answers from PeerSky\'s facts: nothing collected, everything on the person\'s devices, and what web search sends', function () {
    const facts = privacyFacts()
    expect(facts).to.include('P2P Labs, who make PeerSky, have no accounts, no analytics and no servers of their own. Nothing is collected, so there is nothing to share or sell.')
    expect(facts).to.include("Chats, AI memory, notes and models stay on the person's own devices.")
    expect(facts).to.include('on this computer, or on their other devices in their AI mesh, connected directly and encrypted.')
    // Two of their devices that can't meet go through a computer of theirs
    // (peer-llm's relay), as the privacy policy says, in words that say
    // what is true.
    const relayed = "When two of their devices can't reach each other directly, a computer of theirs passes the chat along, still encrypted, and can't read it."
    expect(facts).to.include(`connected directly and encrypted. ${relayed}`)
    expect(privacyFacts({ publicMesh: true })).to.include(`connected directly and encrypted. ${relayed} The public mesh is on`)
    expect(facts).to.include('goes to DuckDuckGo, with a few search words')
    expect(facts).to.include('A place name goes to OpenStreetMap for a map. A VPN hides their IP address from them.')
    expect(facts).to.include('Say plainly that nothing is collected, so nothing can be shared.')
    expect(facts).to.not.match(/consent/i)
    // True for the way AI is set up: the public mesh, or another server.
    expect(privacyFacts({ publicMesh: true })).to.include("a question can run on someone else's device")
    expect(privacyFacts({ builtin: false })).to.include('Answers come from the AI server the person set in Settings, which sees what they ask.')
    expect(privacyFacts({ builtin: false })).to.not.include('AI mesh')
  })

  it('agrees with PeerSky\'s privacy policy', function () {
    const policy = fs.readFileSync(new URL('../../PRIVACY.md', import.meta.url), 'utf8').replace(/\s+/g, ' ')
    expect(policy).to.include('There are no accounts, no analytics and no servers of ours')
    expect(policy).to.include('PeerSky sends DuckDuckGo the question and a few search words your model writes')
    expect(policy).to.include("gets a small map from OpenStreetMap: PeerSky sends the place's name")
    expect(policy).to.include('With it on, your prompts can run on your other devices in the mesh')
    expect(policy).to.include('When two of your devices cannot reach each other directly, as on some mobile networks, they connect through a computer of yours in the same mesh that reaches both')
    expect(policy).to.include('passes along what they send still encrypted and cannot read it')
  })

  // An answer given with memory says what memory said ("your dog is
  // Biscuit"), and the next question in the chat sends it along. Sent with
  // no memory of its own, that question went to a stranger's device.
  it('keeps the rest of a chat off the public mesh once one of its answers stayed on the person\'s own devices', function () {
    expect(keptOwn([{ dataset: { role: 'user' } }, { _own: true }])).to.equal(true)
    expect(keptOwn([{ _memoryFrom: ['Studio'] }])).to.equal(true)
    expect(keptOwn([{ _attached: [{ name: 'contract.pdf' }] }])).to.equal(true)
    expect(keptOwn([{ _own: false, _memoryFrom: null, _attached: [] }, {}, null])).to.equal(false)
    expect(keptOwn()).to.equal(false)
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include('if (usedFolder(chat) || keptOwn(chat)) args.private = true;')
    expect(page).to.include('if (args.private) msgEl._own = true;')
    // Kept with the chat, and read back when it opens again.
    expect(page).to.include('if (m._own) rec.own = true;')
    expect(page).to.include('if (extra?.own === true) div._own = true;')
  })

  it('keeps a question with files, pictures or lines from AI memory off the public mesh', function () {
    expect(keepsOwn({ files: true })).to.equal(true)
    expect(keepsOwn({ memory: true })).to.equal(true)
    expect(keepsOwn({ files: false, memory: false })).to.equal(false)
    expect(keepsOwn()).to.equal(false)
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    // Marked for PeerSky, which plans it on the person's own devices alone:
    // a file or picture that went along, or memory that was not left out.
    expect(page).to.include('if (keepsOwn({ files: request.files, memory: !!memCtx && !request.lean })) args.private = true;')
    expect(page).to.include('const files = [...taken.values()].some(items => items.length > 0);')
    // A question PeerSky plans on a stranger's device goes without memory,
    // and asks the person's other devices for none.
    expect(page).to.include('const stranger = cleanRoute(info?.route)?.public === true;')
    expect(page).to.include("const memory  = made || helpOnly || linkOnly || fileOnly || stranger ? { text: '', devices: [] } : await buildMemoryContext(")
    // And AI Chat says so, where it says the public mesh is on.
    // In words that say what is true: told what never happens, a small
    // model said it happens.
    expect(privacyFacts({ publicMesh: true })).to.include('A question with their files, pictures, notes or AI memory stays on their own devices.')
    expect(privacyFacts({ publicMesh: true })).to.not.match(/\bnever\b/i)
    expect(privacyFacts()).to.not.include('stays on their own devices')
    const policy = fs.readFileSync(new URL('../../PRIVACY.md', import.meta.url), 'utf8').replace(/\s+/g, ' ')
    expect(policy).to.include('A question that carries your files, pictures, notes or AI memory never goes to a stranger')
  })

  it('goes with the question only when it asks about privacy', function () {
    const page = fs.readFileSync(new URL('../../src/pages/p2p/ai-chat/llm-chat.js', import.meta.url), 'utf8')
    expect(page).to.include("const facts = !made && asksPrivacy(question) ? '\\n\\n' + privacyFacts({ builtin, publicMesh: publicMeshOn(info?.route) }) : '';")
    expect(page).to.include('memory + facts + (askFirst')
  })
})
