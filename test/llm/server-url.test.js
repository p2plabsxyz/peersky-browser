import { expect } from 'chai'
import { isLocalOllama, isServerURL, serverURLs } from '../../src/llm/server-url.js'

describe('the Server URL of Another server', function () {
  it('finds the OpenAI API under the address, or at the /v1 it names', function () {
    for (const url of ['http://127.0.0.1:8080', 'http://127.0.0.1:8080/', 'http://127.0.0.1:8080//']) {
      expect(serverURLs(url), url).to.deep.equal({ root: 'http://127.0.0.1:8080', api: 'http://127.0.0.1:8080/v1' })
    }
    for (const url of ['http://127.0.0.1:8080/v1', 'http://127.0.0.1:8080/v1/', ' http://127.0.0.1:8080/V1 ']) {
      expect(serverURLs(url), url).to.deep.equal({ root: 'http://127.0.0.1:8080', api: 'http://127.0.0.1:8080/v1' })
    }
    // A server behind a path keeps it.
    expect(serverURLs('https://box.example/llm/v1')).to.deep.equal({ root: 'https://box.example/llm', api: 'https://box.example/llm/v1' })
  })

  it('keeps Ollama on this computer when nothing is set', function () {
    for (const url of [undefined, null, '', '   ', 7]) {
      expect(serverURLs(url), String(url)).to.deep.equal({ root: 'http://127.0.0.1:11434', api: 'http://127.0.0.1:11434/v1' })
    }
    expect(serverURLs('http://127.0.0.1:11434/').api).to.equal('http://127.0.0.1:11434/v1')
  })

  it("reaches OpenRouter's API, given with its path or without", function () {
    for (const url of ['https://openrouter.ai/api/v1/', 'https://openrouter.ai/api/v1', 'https://openrouter.ai']) {
      expect(serverURLs(url).api, url).to.equal('https://openrouter.ai/api/v1')
    }
  })

  it('takes http and https addresses alone', function () {
    for (const url of ['http://127.0.0.1:8080', 'http://127.0.0.1:8080/v1', 'https://openrouter.ai/api/v1/', 'http://[::1]:8080', ' http://box.local:11434/ ']) {
      expect(isServerURL(url), url).to.equal(true)
    }
    for (const url of ['127.0.0.1:8080', 'localhost:8080', 'file:///etc/hosts', 'javascript:alert(1)', 'ftp://box/', 'peersky://settings', 'http://', '', null, {}]) {
      expect(isServerURL(url), String(url)).to.equal(false)
    }
  })

  it('offers to install Ollama only for Ollama on this computer, at its own port', function () {
    for (const url of ['http://127.0.0.1:11434/', 'http://localhost:11434', 'http://LOCALHOST:11434/v1', 'http://[::1]:11434', '']) {
      expect(isLocalOllama(url), url).to.equal(true)
    }
    for (const url of ['http://127.0.0.1:8080/v1', 'http://localhost:8080', 'http://box.local:11434', 'https://openrouter.ai/api/v1/', 'http://127.0.0.1.example.com:11434', 'http://localhost.example:11434']) {
      expect(isLocalOllama(url), url).to.equal(false)
    }
  })
})
