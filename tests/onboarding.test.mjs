import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'

const exec = promisify(execFile)
const release = new URL('../runtime/tooljet.tar.gz', import.meta.url)
const metadataUtil = 'server/dist/src/modules/meta/util.service.js'
const onboardingChunk = 'frontend/build/2567.c490630f.chunk.js'

test('first workspace opens its new editor without unloading the desktop window', async () => {
  const { stdout } = await exec('tar', ['-xOzf', release.pathname, onboardingChunk], { maxBuffer: 20 * 1024 * 1024 })
  const onboarding = stdout.split('createNewOnboardingApp:function createNewOnboardingApp()')[1]
  assert.ok(onboarding, 'The pinned release must contain the onboarding action')
  const transition = onboarding.match(/,Y=(.*?),\[2\]\}\}\)\}\)\(\)\}/)?.[1]
  assert.ok(transition, 'The pinned onboarding action must contain its final route transition')
  const events = []
  const state = { idx: 1, key: 'onboarding' }
  const window = {
    location: { set href(path) { events.push(['document', path]) } },
    history: { state, replaceState(next, _, path) { events.push(['route', next, path]) } },
    dispatchEvent(event) { events.push(['event', event.type]) },
  }
  runInNewContext('let Y; Y=' + transition, {
    o: { current_organization_slug: 'review-workspace' }, W: 'created-app', eo: { Yd: () => '' }, window,
    PopStateEvent: class PopStateEvent { constructor(type) { this.type = type } },
  })
  assert.deepEqual(events, [['route', state, '/review-workspace/apps/created-app'], ['event', 'popstate']])
})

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
