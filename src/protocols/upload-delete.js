import { deleteOwnPrivateFile, deletePublicUpload, isOwnPrivateUpload } from './hyper-handler.js'
import { deleteIpfsUpload } from './ipfs-handler.js'

// Delete on one of this computer's uploads, from the Hyperdrive app or P2P
// data: a hyper:// file, folder or drive, or an IPFS upload by its root.
export async function deleteUpload (url) {
  const address = typeof url === 'string' ? url : ''
  if (address.startsWith('ipfs://')) return deleteIpfsUpload(address.slice('ipfs://'.length).split(/[/?#]/)[0])
  return await isOwnPrivateUpload(address) ? deleteOwnPrivateFile(address) : deletePublicUpload(address)
}
