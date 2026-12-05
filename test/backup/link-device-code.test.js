import { expect } from 'chai'
import { linkDeviceCodeFrom, linkDeviceCodeKind } from '../../src/backup/link-device-code.js'

// Paste on Link Device reads the clipboard in the main process, since pages
// may not. Only a pairing code or a transfer link comes back to the page.
describe('what Paste on Link Device takes from the clipboard', function () {
  const code = `peersky-identity:${'ab'.repeat(32)}?deviceType=desktop&nonce=${'cd'.repeat(16)}&chat=1`
  const link = `hyper://${'k'.repeat(52)}/backup.zip`

  it('takes a pairing code or a transfer link, trimmed', function () {
    expect(linkDeviceCodeFrom(`  ${code}\n`)).to.equal(code)
    expect(linkDeviceCodeFrom(link)).to.equal(link)
    expect(linkDeviceCodeFrom(link.replace('hyper', 'HYPER'))).to.equal(link.replace('hyper', 'HYPER'))
  })

  it('hands over nothing else that is on the clipboard', function () {
    for (const text of ['', 'my password is hunter2', 'https://example.com', `note: ${link}`, `${link} and more text`, 'peersky-identity:', 'hyper://', null, undefined]) {
      expect(linkDeviceCodeFrom(text)).to.equal('')
    }
  })

  it('takes a code copied from a mail as the device made it', function () {
    const made = `peersky-identity:${'ab'.repeat(32)}?nonce=${'cd'.repeat(16)}&deviceType=mobile&chat=1&notes=1&link=1`
    const mailed = made.replace('&notes', '¬es').replace('&chat', '\n&chat')
    expect(linkDeviceCodeFrom(mailed)).to.equal(made)
    expect(linkDeviceCodeKind(mailed)).to.equal('pairing')
  })

  it('refuses anything far longer than a code', function () {
    expect(linkDeviceCodeFrom(`hyper://${'a'.repeat(5000)}`)).to.equal('')
  })
})

// Link Device checks what is pasted or typed before anything is fetched or
// sent: he typed hyper://abcd, it went ahead, and failed a minute later.
describe('what a code or link given to Link Device is', function () {
  const key = 'yhdoqba8yhdoqba8yhdoqba8yhdoqba8yhdoqba8yhdoqba8yhdo'
  const code = `peersky-identity:${'ab'.repeat(32)}?deviceType=mobile&nonce=${'cd'.repeat(16)}&chat=1&notes=1&link=1`

  it('knows a pairing code from a transfer link, by their real form', function () {
    expect(linkDeviceCodeKind(code)).to.equal('pairing')
    expect(linkDeviceCodeKind(`  ${code}\n`)).to.equal('pairing')
    expect(linkDeviceCodeKind(`hyper://${key}/backup.zip`)).to.equal('transfer')
    expect(linkDeviceCodeKind(`hyper://${key}/transfer.peersky`)).to.equal('transfer')
    expect(linkDeviceCodeKind(`hyper://${'0f'.repeat(32)}`)).to.equal('transfer')
    expect(linkDeviceCodeKind('')).to.equal('empty')
  })

  it('turns down a link or code that cannot be one', function () {
    for (const text of [
      'hyper://abcl', // l is in no key
      `hyper://${key}y`, // one letter too many
      `hyper://${key.slice(0, 40)}/backup.zip`, // too short for a key
      'hyper://abcd/backup.zip',
      'https://example.com',
      'hyperr://abcd',
      'peersky-identity:zz',
      'random words',
      `hyper://${'a'.repeat(5000)}`
    ]) {
      expect(linkDeviceCodeKind(text), text).to.equal('invalid')
    }
  })

  it('waits on text that is still being typed, which Enter then turns down', function () {
    for (const text of ['h', 'hyper:/', 'hyper://', 'hyper://abcd', 'peersky-identity:', `peersky-identity:${'ab'.repeat(32)}?nonce=xyz`]) {
      expect(linkDeviceCodeKind(text), text).to.equal('partial')
    }
  })
})
