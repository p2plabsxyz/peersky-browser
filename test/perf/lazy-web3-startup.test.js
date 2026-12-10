/**
 * Startup cost of web3:// pages and ENS names.
 *
 * The web3 chain list (web3protocol/chains, over 2,000 chains) took a few
 * hundred ms of the main process to load and build, twice at every start:
 * once in config.js for the Ethereum RPC address ENS names use, and once for
 * the web3:// client. It is now built on its first use, once, and shared.
 *
 * Like lazy-p2p-startup.test.js, these assert the shape, not a duration.
 */

import { expect } from 'chai'
import sinon from 'sinon'
import esmock from 'esmock'

const MAINNET = { id: 1, rpcUrls: ['https://rpc.example.com', 'https://rpc2.example.com'] }

function fakeChains () {
  return { getDefaultChainList: sinon.stub().returns([{ id: 10, rpcUrls: ['https://op.example.com'] }, MAINNET]) }
}

function fakeClient () {
  const made = []
  const fetchUrl = sinon.stub().resolves({ output: 'ok', httpCode: 200, httpHeaders: { 'Content-Type': 'text/plain' } })
  class Client {
    constructor (chainList) {
      made.push(chainList)
      this.fetchUrl = fetchUrl
    }
  }
  return { made, fetchUrl, module: { Client } }
}

// The chain list and the web3 client are imported on first use, after the
// module itself loaded, so their mocks are kept (esmock.p) until the test ends.
const loaded = []
async function load (path, mocks) {
  const module = await esmock.p(path, {}, mocks)
  loaded.push(module)
  return module
}

describe('web3 chain list at start', function () {
  afterEach(function () {
    sinon.restore()
    while (loaded.length) esmock.purge(loaded.pop())
  })

  it('loading config.js builds no chain list', async function () {
    const chains = fakeChains()
    await load('../../src/protocols/config.js', { 'web3protocol/chains': chains })
    expect(chains.getDefaultChainList.called).to.equal(false)
  })

  it('making the web3:// handler builds no chain list and no client', async function () {
    const chains = fakeChains()
    const client = fakeClient()
    const { createHandler } = await load('../../src/protocols/web3-handler.js', {
      'web3protocol/chains': chains,
      web3protocol: client.module
    })
    await createHandler()
    expect(chains.getDefaultChainList.called).to.equal(false)
    expect(client.made).to.have.length(0)
  })

  it('the first web3:// requests build the list and the client once, for all of them', async function () {
    const chains = fakeChains()
    const client = fakeClient()
    const { createHandler } = await load('../../src/protocols/web3-handler.js', {
      'web3protocol/chains': chains,
      web3protocol: client.module
    })
    const handler = await createHandler()

    const together = await Promise.all([handler({ url: 'web3://a.example/' }), handler({ url: 'web3://b.example/' })])
    const later = await handler({ url: 'web3://c.example/' })

    expect([...together, later].map((r) => r.status)).to.deep.equal([200, 200, 200])
    expect(chains.getDefaultChainList.callCount).to.equal(1)
    expect(client.made).to.have.length(1)
    expect(client.made[0]).to.equal(chains.getDefaultChainList.firstCall.returnValue)
    expect(client.fetchUrl.callCount).to.equal(3)
  })

  it('a list that failed to build is built again on the next web3:// request', async function () {
    sinon.stub(console, 'error')
    const chains = fakeChains()
    chains.getDefaultChainList.onFirstCall().throws(new Error('broken list'))
    const client = fakeClient()
    const { createHandler } = await load('../../src/protocols/web3-handler.js', {
      'web3protocol/chains': chains,
      web3protocol: client.module
    })
    const handler = await createHandler()

    const failed = await handler({ url: 'web3://a.example/' })
    expect(failed.status).to.equal(500)
    expect(await failed.text()).to.contain('broken list')

    const next = await handler({ url: 'web3://a.example/' })
    expect(next.status).to.equal(200)
    expect(chains.getDefaultChainList.callCount).to.equal(2)
    expect(client.made).to.have.length(1)
  })

  it('ENS names get Ethereum mainnet\'s first RPC address, from the same list', async function () {
    const chains = fakeChains()
    const { ethereumRpcUrl, web3ChainList } = await load('../../src/protocols/web3-chains.js', { 'web3protocol/chains': chains })
    expect(chains.getDefaultChainList.called).to.equal(false)

    expect(await ethereumRpcUrl()).to.equal('https://rpc.example.com')
    expect(await ethereumRpcUrl()).to.equal('https://rpc.example.com')
    expect(await web3ChainList()).to.equal(chains.getDefaultChainList.firstCall.returnValue)
    expect(chains.getDefaultChainList.callCount).to.equal(1)
  })

  it('the real chain list still gives ENS names an address', async function () {
    const { ethereumRpcUrl } = await import('../../src/protocols/web3-chains.js')
    expect(await ethereumRpcUrl()).to.match(/^https:\/\/\S+$/)
  })
})
