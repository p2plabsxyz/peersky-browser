// The chain list web3:// pages and ENS names need (web3protocol/chains):
// over 2,000 chains, built from a 1 MB list and viem's chains. Loading and
// building it takes a few hundred ms of the main process, so it is built on
// its first use, never at start, and once. A build that fails is tried
// again on the next use.
let building = null

export function web3ChainList () {
  if (!building) {
    building = import('web3protocol/chains')
      .then(({ getDefaultChainList }) => getDefaultChainList())
      .catch((err) => {
        building = null
        throw err
      })
  }
  return building
}

// Where ENS names are looked up: Ethereum mainnet's first RPC address.
export async function ethereumRpcUrl () {
  const mainnet = (await web3ChainList()).find((chain) => chain.id === 1)
  const url = mainnet?.rpcUrls?.[0]
  if (!url) throw new Error('No RPC address for Ethereum mainnet')
  return url
}
