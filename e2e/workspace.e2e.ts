import { expect, test } from 'acdev/test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

test('creates a local ToolJet administrator and workspace in a Dopame window', { timeout: 900000 }, async ({ app }) => {
  const window = app!
  const name = window.getByPlaceholder('Enter your name')
  await expect.poll(async () => {
    try { if (await name.isVisible()) return true } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('did not answer "snapshot"')) throw error
    }
    await delay(1000)
    return false
  }, { timeout: 720000, message: 'ToolJet admin setup opens after first installation' }).toBe(true)
  await name.fill('ToolJet Reviewer')
  await window.getByPlaceholder('Enter your work email').fill('review-' + randomUUID() + '@example.test')
  await window.getByPlaceholder('Create a password').fill('Tj!9' + randomUUID())
  async function navigate(label: string) {
    // A completed upstream navigation can destroy the old document before the driver acknowledges the click.
    try { await window.getByRole('button', { name: label, exact: true }).click() }
    catch (error) {
      if (!(error instanceof Error) || !error.message.includes('page went away')) throw error
    }
  }
  await navigate('Sign up')
  const workspace = window.getByPlaceholder('Enter workspace name')
  await expect(workspace).toBeVisible({ timeout: 90000 })
  await workspace.fill('Dopame Workshop')
  await navigate('Continue')
  await expect(window.getByRole('button', { name: 'Components', exact: true })).toBeVisible({ timeout: 90000 })
})
