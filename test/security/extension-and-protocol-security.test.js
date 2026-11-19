import { expect } from 'chai'
import { readFile } from 'fs/promises'

import ManifestValidator from '../../src/extensions/manifest-validator.js'
import DEFAULT_POLICY from '../../src/extensions/policy.js'
import { ERR, validateInstallSource } from '../../src/extensions/util.js'
import { enforceExtensionWritePolicy } from '../../src/extensions/request-policy.js'

describe('Protocol and extension security guardrails', function () {
  it('keeps P2P and peersky schemes fetch-enabled and webviews sandboxed', async function () {
    const mainJs = await readFile('src/main.js', 'utf8')

    expect(mainJs).to.match(/supportFetchAPI\s*:\s*true/)
    expect(mainJs).to.match(/sessionProtocol\.handle\(\s*["']peersky["']/)
    const hasIpfsRegistration =
      /sessionProtocol\.handle\(\s*["']ipfs["']/.test(mainJs) ||
      /sessionProtocol\.registerStreamProtocol\(\s*["']ipfs["']/.test(mainJs)
    expect(hasIpfsRegistration).to.equal(true)
    expect(mainJs).to.match(/sessionProtocol\.handle\(\s*["']hyper["']/)

    expect(mainJs).to.match(/will-attach-webview/)
    expect(mainJs).to.match(/webPreferences\.nodeIntegration\s*=\s*false/)
    expect(mainJs).to.match(/webPreferences\.contextIsolation\s*=\s*true/)
    expect(mainJs).to.match(/webPreferences\.sandbox\s*=\s*true/)
    // Pages that name no character set (Agregore's examples) read as UTF-8.
    expect(mainJs).to.match(/webPreferences\.defaultEncoding\s*=\s*'UTF-8'/)

    const ipfsHandlerJs = await readFile('src/protocols/ipfs-handler.js', 'utf8')
    expect(ipfsHandlerJs).to.match(/enforceExtensionWritePolicy/)
    // The options object may carry more than the policy hook (eg lazy startup);
    // what matters is that the write policy is still wired into the handler.
    expect(mainJs).to.match(
      /createIPFSHandler\(\s*ipfsOptions\s*,\s*session\s*,\s*\{[^}]*\bisExtensionWriteAllowed\b[^}]*\}\s*\)/
    )
  })

  it('blocks extension writes to ipfs:// without permission and allows them with explicit grant', async function () {
    const extensionRequest = {
      method: 'PUT',
      url: 'ipfs://bafyfoo/index.html',
      referrer: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
      headers: {}
    }

    const blocked = await enforceExtensionWritePolicy({
      request: extensionRequest,
      scheme: 'ipfs',
      isExtensionWriteAllowed: async () => false
    })
    expect(blocked).to.not.equal(null)
    expect(blocked.status).to.equal(403)
    const body = await blocked.text()
    expect(body).to.include('not allowed to write ipfs content')

    const allowed = await enforceExtensionWritePolicy({
      request: extensionRequest,
      scheme: 'ipfs',
      isExtensionWriteAllowed: async () => true
    })
    expect(allowed).to.equal(null)

    const nonExtension = await enforceExtensionWritePolicy({
      request: { ...extensionRequest, referrer: 'ipfs://bafyfoo/' },
      scheme: 'ipfs',
      isExtensionWriteAllowed: async () => false
    })
    expect(nonExtension).to.equal(null)

    const getRequest = await enforceExtensionWritePolicy({
      request: { ...extensionRequest, method: 'GET' },
      scheme: 'ipfs',
      isExtensionWriteAllowed: async () => false
    })
    expect(getRequest).to.equal(null)
  })

  it('enforces manifest permission risk checks', function () {
    const validator = new ManifestValidator(DEFAULT_POLICY)

    const blockedResult = validator.validate({
      manifest_version: 3,
      name: 'Blocked API',
      version: '1.0.0',
      permissions: ['nativeMessaging'],
      host_permissions: []
    })

    expect(blockedResult.isValid).to.equal(false)
    expect(blockedResult.errors.join(' ')).to.contain('Blocked permission: nativeMessaging')

    const dangerousResult = validator.validate({
      manifest_version: 3,
      name: 'Dangerous Host',
      version: '1.0.0',
      permissions: ['storage'],
      host_permissions: ['<all_urls>']
    })

    expect(dangerousResult.warnings.join(' ')).to.contain('High-risk host permission')

    const sidePanelResult = validator.validatePermissions(['sidePanel', 'storage'])
    expect(sidePanelResult.allowed).to.equal(true)
    expect(sidePanelResult.warnings.join(' ')).to.not.contain('sidePanel')
    expect(sidePanelResult.permissionDetails.find((d) => d.permission === 'sidePanel').category)
      .to.equal('safe')

    // permissionConfig classifies debugger as blocked even when policy does not
    // list it — wording must use the assessed category, not "unknown".
    const debuggerResult = validator.validatePermissions(['debugger'])
    expect(debuggerResult.warnings.join(' ')).to.contain('Blocked permission: debugger')
    expect(debuggerResult.warnings.join(' ')).to.not.contain('Unknown or unclassified permission: debugger')
  })

  it('rejects traversal patterns in extension install paths', async function () {
    try {
      await validateInstallSource('../evil-extension', {
        allowDirectories: true,
        allowFiles: true,
        allowedFileExtensions: ['.zip', '.crx']
      })
      throw new Error('expected validateInstallSource to throw')
    } catch (error) {
      expect(error.code).to.equal(ERR.E_PATH_TRAVERSAL)
    }
  })

  it('keeps extension API scoped and external pages minimal in preload', async function () {
    const preload = await readFile('src/pages/unified-preload.js', 'utf8')

    // Scheme and host, never a substring of the href. See preload-page-context.test.js.
    expect(preload).to.match(/const\s+isExtensions\s*=\s*isPeerskyPage\(\s*['"]extensions['"]\s*\)/)
    expect(preload).to.not.match(/url\.includes\(\s*['"]peersky:\/\//)
    expect(preload).to.not.match(/url\.includes\(\s*['"]agregore/)
    expect(preload).to.match(/const\s+isExternal\s*=\s*!isInternal/)
    expect(preload).to.match(/extensions\s*:\s*extensionAPI/)
    expect(preload).to.match(/External minimal API exposed \(no settings access\)/)
  })

  it('has onboardingCompleted in settings defaults and validators', async function () {
    const settingsJs = await readFile('src/settings-manager.js', 'utf8')
    expect(settingsJs).to.match(/onboardingCompleted:\s*false/)
    expect(settingsJs).to.match(/onboardingCompleted:\s*\([^)]*\)\s*=>\s*typeof\s+[a-zA-Z0-9_]+\s*===\s*['"]boolean['"]/)
  })
})
