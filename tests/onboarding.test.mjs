import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'

const exec = promisify(execFile)
const release = new URL('../runtime/tooljet.tar.gz', import.meta.url)
const metadataUtil = 'server/dist/src/modules/meta/util.service.js'
const onboardingChunk = 'frontend/build/2567.c490630f.chunk.js'
const paletteChunk = 'frontend/build/3719.a091bdfa.chunk.js'

test('workspace setup keeps the entered name and its validation when older lookups finish', async () => {
  const { stdout } = await exec('tar', ['-xOzf', release.pathname, onboardingChunk], { maxBuffer: 20 * 1024 * 1024 })
  const self = {}
  runInNewContext(stdout, { self })
  const factory = self.rspackChunkfrontend[0][1][540533]
  const state = [], pending = new Map()
  let cursor = 0, initialEffect
  const react = {
    useState(initial) {
      const at = cursor++
      if (!(at in state)) state[at] = initial
      return [state[at], value => { state[at] = typeof value === 'function' ? value(state[at]) : value }]
    },
    useRef(initial) {
      const at = cursor++
      return state[at] ??= { current: initial }
    },
    useEffect(callback) { initialEffect ??= callback },
    createElement(type, props, child) { return { props, child } },
  }
  // The pinned Rspack factory imports React, the two stores and the name lookup.
  const imports = {
    296540: react,
    535312: { A: () => ({}) }, 515857: { A: () => ({ adminDetails: { email: 'admin@example.test' } }) },
    255807: { w() {} },
    587372: { fC: name => new Promise((resolve, reject) => pending.set(name, { resolve, reject })) },
  }
  const load = id => imports[id] || {}
  load.a = (_, initialize) => initialize(dependencies => dependencies, error => { if (error) throw error })
  const component = {}
  factory({}, component, load)
  function render() { cursor = 0; return component.A() }
  const enter = value => render().child.props.onChange({ target: { value } })
  const tick = () => new Promise(resolve => setImmediate(resolve))

  render()
  initialEffect()
  const first = enter('Earlier choice')
  const latest = enter('Design Studio')
  pending.get('Design Studio').resolve()
  await latest
  pending.get('Earlier choice').reject({ error: 'Already used' })
  await first
  pending.get('My workspace').resolve()
  await tick()
  pending.get("Example's workspace").resolve()
  await tick()
  const saved = render()
  assert.equal(saved.child.props.value, 'Design Studio')
  assert.equal(saved.child.props.error, '')
  assert.equal(saved.props.isFormValid, true)

  const older = enter('Another choice')
  await enter('')
  pending.get('Another choice').resolve()
  await older
  const cleared = render()
  assert.equal(cleared.child.props.value, '')
  assert.equal(cleared.child.props.error, 'Workspace name is required')
  assert.equal(cleared.props.isFormValid, false)

  state.length = 0
  initialEffect = undefined
  render()
  initialEffect()
  pending.get('My workspace').resolve()
  await tick()
  pending.get("Example's workspace").resolve()
  await tick()
  assert.equal(render().child.props.value, "Example's workspace")
  assert.equal(render().props.isFormValid, true)
})

test('published CE pages load the packaged logo from the root and use the built-in stylesheet', async () => {
  const chunks = ['frontend/build/main.49dec6af.js', onboardingChunk, 'frontend/build/5683.8b064f2a.chunk.js']
  const { stdout } = await exec('tar', ['-xOzf', release.pathname, ...chunks], { maxBuffer: 24 * 1024 * 1024 })
  const viewerUrl = 'http://acde.local/applications/example'
  const logos = [...stdout.matchAll(/"([^"]*?assets\/images\/tj-logo\.svg)"/g)].map(match => match[1])
  assert.equal(logos.length, 5)
  for (const logo of logos) assert.equal(new URL(logo, viewerUrl).pathname, '/assets/images/tj-logo.svg')

  const service = stdout.match(/function getForAppViewerEditor\([^)]*\)\{[\s\S]*?\}function getForPublicApp\([^)]*\)\{[\s\S]*?\}(?=i=)/)
  assert.ok(service, 'Both published viewer entry points must be present')
  const readers = runInNewContext(service[0] + ';[getForAppViewerEditor, getForPublicApp]', {
    fetch() { throw new Error('The Community Edition has no workspace CSS provider') },
  })
  for (const read of readers) assert.equal((await read('an-app')).css, '')
})

test('the CE branding API supplies root-relative defaults on published URLs', async () => {
  const brandingModule = 'server/dist/src/modules/white-labelling/constant/index.js'
  const { stdout } = await exec('tar', ['-xOzf', release.pathname, brandingModule])
  const exports = {}
  runInNewContext(stdout, { exports })
  const defaults = exports.DEFAULT_WHITE_LABELLING_SETTINGS
  const published = 'http://acde.local/applications/existing-app'
  assert.equal(new URL(defaults.white_label_logo, published).pathname, '/assets/images/tj-logo.svg')
  assert.equal(new URL(defaults.white_label_favicon, published).pathname, '/assets/images/logo.svg')
})

test('the named palette button places its widget through the original drop handler and restores drag state', async () => {
  const { stdout } = await exec('tar', ['-xOzf', release.pathname, paletteChunk], { maxBuffer: 10 * 1024 * 1024 })
  const props = stdout.match(/i\.createElement\("button",(\{ref:j,type:"button","aria-label":"Add "[\s\S]*?"data-cy":"custom-component-"\.concat\(r.toLowerCase\(\)\)\})/)
  assert.ok(props, 'The Rocket palette must expose a real, named button')
  let position = null, placed = null
  const store = { actions: { setGhostDragPosition: value => { position = value } }, getGhostDragPosition: () => position }
  const tile = runInNewContext('(' + props[1] + ')', {
    j: null, x: 'Data Table', r: 'DataTable', t: 'PackComponent', n: { displayName: 'DataTable' }, f: null,
    m: { H1: { getState: () => store } }, document: { getElementById: name => name === 'real-canvas' && ({
      getBoundingClientRect: () => ({ left: 100, top: 50 }),
      querySelectorAll: () => [{ getBoundingClientRect: () => ({ bottom: 280 }) }],
    }) },
    g: (item, parent) => { placed = [item.component.displayName, parent, position.frozenTargetRect.top] },
  })
  assert.equal(tile['aria-label'], 'Add Data Table to canvas')
  tile.onClick()
  assert.deepEqual(placed, ['DataTable', 'canvas', 300])
  assert.equal(position, null)
})

test('editor workspace menu uses the router in the current ToolJet window', async () => {
  const { stdout } = await exec('tar', ['-xOzf', release.pathname, onboardingChunk], { maxBuffer: 20 * 1024 * 1024 })
  const routes = [
    ['database-option', 'database'],
    ['data-source-option', 'data_sources'],
    ['workspace-constants-option', 'workspace_constants'],
  ]
  for (const [menuItem, route] of routes) {
    const props = stdout.match(new RegExp('et\\.createElement\\(er\\.N_,\\{([^{}]*"data-cy":"' + menuItem + '")\\}'))?.[1]
    assert.ok(props, 'The pinned editor menu must use a Router Link for ' + menuItem)
    assert.ok(props.includes('to:(0,eo.XC)("' + route + '")'))
    assert.doesNotMatch(props, /target:/, menuItem + ' must keep the current Dopame window')
  }
})

test('first workspace authorizes the new session before opening its editor without unloading', async () => {
  const { stdout } = await exec('tar', ['-xOzf', release.pathname, onboardingChunk], { maxBuffer: 20 * 1024 * 1024 })
  const onboarding = stdout.split('createNewOnboardingApp:function createNewOnboardingApp()')[1]
  assert.ok(onboarding, 'The pinned release must contain the onboarding action')
  const transition = onboarding.match(/,Y=(.*?),\[2\]\}\}\)\}\)\(\)\}/)?.[1]
  assert.ok(transition, 'The pinned onboarding action must contain its final route transition')
  const events = []
  const state = { idx: 1, key: 'onboarding' }
  let authorizedCallback
  const window = {
    location: { set href(path) { events.push(['document', path]) } },
    history: { state, replaceState(next, _, path) { events.push(['route', next, path]) } },
    dispatchEvent(event) { events.push(['event', event.type]) },
  }
  runInNewContext('let Y; Y=' + transition, {
    o: { current_organization_id: 'workspace-id', current_organization_slug: 'review-workspace' },
    W: 'created-app', eo: { Yd: () => '' }, window,
    dopameWorkspaceAuth: {
      DA(update) { events.push(['session', { ...update }]) },
      Bc(workspaceId, slug, callback, path) {
        events.push(['authorize', workspaceId, slug, path])
        authorizedCallback = callback
      },
    },
    PopStateEvent: class PopStateEvent { constructor(type) { this.type = type } },
  })
  const path = '/review-workspace/apps/created-app'
  assert.deepEqual(events, [
    ['session', { authentication_status: null, authentication_failed: null, isOrgSwitchingFailed: null }],
    ['authorize', 'workspace-id', 'review-workspace', path],
  ])
  authorizedCallback()
  assert.deepEqual(events.slice(2), [
    ['session', { authentication_status: true }],
    ['route', state, path],
    ['event', 'popstate'],
  ])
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

test('both packaged databases allow a slow local authentication during first startup', async () => {
  const { stdout } = await exec('tar', ['-xOzf', release.pathname, 'server/dist/ormconfig.js'])
  const exported = {}
  const requireConfig = name => {
    assert.equal(name, './scripts/database-config-utils')
    return { getEnvVars: () => ({ NODE_ENV: 'production' }) }
  }
  runInNewContext(stdout, { require: requireConfig, exports: exported, __dirname: '/tooljet/server/dist' })
  for (const config of [exported.ormconfig, exported.tooljetDbOrmconfig]) {
    assert.ok(config.connectTimeoutMS >= 30000, config.name + ' local connection timeout was ' + config.connectTimeoutMS)
  }
})
