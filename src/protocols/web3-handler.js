import { web3ChainList } from './web3-chains.js'

export async function createHandler () {
  // The web3 client is made on the first web3:// request, not at start: it
  // needs the chain list (web3-chains.js), and both take a few hundred ms of
  // the main process to load. A failed try is made again on the next request.
  let client = null
  function web3Client () {
    if (!client) {
      client = Promise.all([import('web3protocol'), web3ChainList()])
        .then(([{ Client }, chainList]) => new Client(chainList))
        .catch((err) => {
          client = null
          throw err
        })
    }
    return client
  }

  return async function protocolHandler (request) {
    const { url } = request

    try {
      const fetchedWeb3Url = await (await web3Client()).fetchUrl(url)
      return new Response(fetchedWeb3Url.output, {
        status: fetchedWeb3Url.httpCode,
        headers: fetchedWeb3Url.httpHeaders
      })
    } catch (error) {
      console.error('Error fetching with Web3 protocol:', error)

      const errorResponse = `Error fetching with Web3 protocol: ${error.message}\n` +
        `RPC URLs: ${error.rpcUrls?.join(', ')}\n` +
        `RPC URLs Errors: ${error.rpcUrlsErrors?.join(', ')}`

      return new Response(errorResponse, {
        status: 500,
        headers: { 'Content-Type': 'text/plain' }
      })
    }
  }
}
