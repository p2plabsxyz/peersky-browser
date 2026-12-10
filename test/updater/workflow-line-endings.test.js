// The built-in apps are other repos, with no .gitattributes of their own, and
// git on Windows checked their files out with CRLF: 38 tests that read their
// source failed there, in CI and in the release job, which runs the tests
// before it builds. Each workflow that runs the tests turns that off before
// its checkout.

import { expect } from 'chai'
import { readFile } from 'fs/promises'

const read = async (name) => (await readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n')

describe('line endings in the workflows that run the tests', function () {
  for (const name of ['ci.yml', 'build.yml']) {
    it(`${name} keeps LF in every checkout, the built-in apps' included`, async function () {
      const workflow = await read(name)
      expect(workflow).to.include('npm run test:ci')
      const lf = workflow.indexOf('run: git config --global core.autocrlf false')
      expect(lf, 'the step that keeps LF').to.be.above(-1)
      expect(lf, 'before the checkout').to.be.below(workflow.indexOf('uses: actions/checkout@'))
      // And before npm ci, whose postinstall checks out the apps.
      expect(lf).to.be.below(workflow.indexOf('command: npm ci'))
    })
  }
})

// The integration tests open real app windows that talk to each other, and a
// busy Windows runner once took too long for one (P2PMD's 3-peer sync): each
// workflow tries them a second time before it fails.
describe('the integration tests in the workflows', function () {
  for (const name of ['ci.yml', 'build.yml']) {
    it(`${name} tries them twice before failing`, async function () {
      const workflow = await read(name)
      const step = workflow.slice(workflow.indexOf('- name: Run integration test'))
      const body = step.slice(0, step.indexOf('\n      - name:', 1) + 1 || undefined)
      expect(body).to.include('uses: nick-fields/retry@v3')
      expect(body).to.include('max_attempts: 2')
      expect(body).to.include('command: npm run test:integration')
    })
  }
})
