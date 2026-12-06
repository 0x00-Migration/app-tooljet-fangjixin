import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'

const exec = promisify(execFile)
const release = new URL('../runtime/tooljet.tar.gz', import.meta.url)
const metadataUtil = 'server/dist/src/modules/meta/util.service.js'

test('local onboarding saves its state without contacting the ToolJet hub when telemetry is disabled', {
  skip: process.platform !== 'linux' || process.arch !== 'x64',
}, async () => {
  const { stdout } = await exec('tar', ['--occurrence', '-xOzf', release.pathname, metadataUtil])
  const exports = {}
  const requests = []
  runInNewContext(stdout, {
    exports,
    require(id) {
      if (id === '@nestjs/common') return { Injectable: () => value => value }
      if (id === 'got') return { default: async url => { requests.push(url) } }
      return {}
    },
  })
  const values = { NODE_ENV: 'production', DISABLE_TOOLJET_TELEMETRY: 'true' }
  const service = new exports.MetadataUtilService({ get: key => values[key] })
  const updates = []
  service.getMetaData = async () => ({ id: 'local-installation' })
  service.updateMetaData = async ({ onboarded }) => { updates.push(onboarded) }
  await service.finishOnboarding({ name: 'Local Admin', email: 'admin@example.test', companyName: 'Workshop' })
  assert.deepEqual(updates, [true])
  assert.deepEqual(requests, [])

  values.DISABLE_TOOLJET_TELEMETRY = 'false'
  await service.finishOnboarding({ name: 'Local Admin', email: 'admin@example.test', companyName: 'Workshop' })
  assert.deepEqual(updates, [true, true])
  assert.deepEqual(requests, ['https://hub.tooljet.io/subscribe'])
})
