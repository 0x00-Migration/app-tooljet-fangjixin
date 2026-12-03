import test from 'node:test'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const release = fileURLToPath(new URL('../runtime/tooljet.tar.gz', import.meta.url))

test('the packaged migration entities register their wallet enum in either import order', {
  skip: process.platform !== 'linux' || process.arch !== 'x64',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tooljet-entities-'))
  try {
    await run('tar', ['-xzf', release, '-C', dir, 'server'])
    const check = `
      const assert = require('node:assert/strict')
      require('reflect-metadata')
      require('./dist/src/entities/' + process.env.TOOLJET_TEST_FIRST_ENTITY + '.entity.js')
      const feature = require('./dist/src/entities/organizations_ai_feature.entity.js')
      const history = require('./dist/src/entities/organization_ai_credit_history.entity.js')
      const columns = require('typeorm').getMetadataArgsStorage().columns
      for (const entity of [feature.OrganizationsAiFeature, history.OrganizationAiCreditHistory]) {
        const wallet = columns.find(column => column.target === entity && column.propertyName === 'walletType')
        assert.deepEqual(Object.values(wallet.options.enum).sort(), ['fixed', 'recurring', 'topup'])
      }
    `
    for (const first of ['organizations_ai_feature', 'organization_ai_credit_history']) {
      await run('bun', ['--no-install', '-e', check], {
        cwd: join(dir, 'server'), env: { ...process.env, TOOLJET_TEST_FIRST_ENTITY: first },
      })
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
