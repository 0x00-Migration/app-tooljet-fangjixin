import { expect, test } from 'acdev/test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

test('creates a workspace and saves dragged form components in Dopame', { timeout: 960000 }, async ({ app }) => {
  const window = app!
  type Control = ReturnType<typeof window.getByPlaceholder>
  async function waitForPage(controls: Control[], timeout: number, message: string) {
    await expect.poll(async () => {
      try {
        for (const control of controls) if (await control.isVisible()) return true
      } catch (error) {
        if (!(error instanceof Error) || !/page went away|did not answer "snapshot"/.test(error.message)) throw error
      }
      await delay(1000)
      return false
    }, { timeout, message }).toBe(true)
  }
  const name = window.getByPlaceholder('Enter your name')
  await waitForPage([name], 720000, 'ToolJet admin setup opens after first installation')
  const [workspaceRoute, releaseRoute, healthRoute, apiRoute] = await window.evaluate<{
    status: number
    type: string
  }[]>(`Promise.all([
    ['/api-team/database', 'GET'],
    ['/applications/test-app', 'HEAD'],
    ['/health', 'GET'],
    ['/api/missing', 'GET'],
  ].map(async ([path, method]) => {
    const response = await fetch(path, { method, headers: { Accept: 'text/html' } })
    return { status: response.status, type: response.headers.get('content-type') || '' }
  }))`)
  expect(workspaceRoute.status).toBe(200)
  expect(workspaceRoute.type).toContain('text/html')
  expect(releaseRoute.status).toBe(200)
  expect(releaseRoute.type).toContain('text/html')
  expect(healthRoute.status).toBe(200)
  expect(healthRoute.type).not.toContain('text/html')
  expect(apiRoute.status).toBe(404)
  expect(apiRoute.type).toContain('application/json')
  const email = 'review-' + randomUUID() + '@example.test'
  const password = 'Tj!9' + randomUUID()
  await name.fill('ToolJet Reviewer')
  await window.getByPlaceholder('Enter your work email').fill(email)
  await window.getByPlaceholder('Create a password').fill(password)
  async function navigate(control: Control) {
    // A completed upstream navigation can destroy the old document before the driver acknowledges the click.
    try { await control.click() }
    catch (error) {
      if (!(error instanceof Error) || !error.message.includes('page went away')) throw error
    }
  }
  await navigate(window.getByRole('button', { name: 'Sign up', exact: true }))
  const workspace = window.getByPlaceholder('Enter workspace name')
  await waitForPage([workspace], 90000, 'Workspace setup opens after signup')
  await workspace.fill('Dopame Workshop')
  await navigate(window.getByRole('button', { name: 'Continue', exact: true }))
  const palette = window.getByRole('button', { name: 'Components', exact: true })
  const login = window.getByRole('button', { name: 'Sign in', exact: true })
  const defaultApp = window.locator('[data-cy="my-app-card"]')
  await waitForPage([palette, login, defaultApp], 120000, 'The new workspace can be opened')
  if (await login.isVisible()) {
    await window.getByPlaceholder('Enter your work email').fill(email)
    await window.getByPlaceholder('Enter password').fill(password)
    await navigate(login)
  }
  await waitForPage([palette, defaultApp], 120000, 'The administrator can open the first app')
  await expect.poll(() => window.evaluate<string>(
    "fetch('/api/session').then(response => response.json()).then(session => session.current_organization_name)"
  ), { timeout: 30000 }).toBe('Dopame Workshop')
  if (!await palette.isVisible()) {
    await defaultApp.hover()
    await navigate(window.locator('[data-cy="my-app-card"] [data-cy="edit-button"]'))
    await waitForPage([palette], 120000, 'The first app opens in the editor')
  }
  const search = window.getByRole('textbox', { name: 'Search components' })
  // Read the persisted component list from ToolJet after each drop.
  const savedComponents = () => window.evaluate<string[]>(`(async () => {
    const appId = location.pathname.split('/apps/')[1].split('/')[0]
    const session = await (await fetch('/api/session')).json()
    const response = await fetch('/api/apps/' + appId, {headers: {'tj-workspace-id': session.current_organization_id}})
    if (!response.ok) throw new Error('Could not read the saved app: ' + response.status)
    const page = (await response.json()).pages[0]
    return Object.values(page.components || {}).map(widget => widget.component.name)
  })()`)
  for (const [label, key] of [['Form', 'form'], ['Data Table', 'datatable']]) {
    if (!await search.isVisible()) await palette.click()
    await search.fill(label)
    await window.getByRole('button', { name: 'Add ' + label + ' to canvas', exact: true })
      .dragTo(window.getByRole('region', { name: 'Page canvas', exact: true }))
    await expect.poll(savedComponents, { timeout: 45000 }).toContain(key + '1')
  }
  await window.getByRole('button', { name: '连接表单与数据表' }).click()
  const connection = window.getByRole('dialog', { name: '连接表单与数据表' })
  await connection.getByText('新建内置数据表', { exact: true }).click()
  await connection.getByLabel('新表名称').fill('feedback_' + randomUUID().slice(0, 8))
  await connection.getByRole('button', { name: '创建数据表' }).click()
  await expect(connection.getByRole('status')).toContainText('已创建', { timeout: 30000 })
  await connection.getByRole('button', { name: '保存表单绑定' }).click()
  await expect(connection.getByRole('status')).toContainText('save_form1、list_datatable1', { timeout: 30000 })
})
