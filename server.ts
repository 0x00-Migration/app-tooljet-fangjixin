import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { supervise } from './src/supervisor.mjs'

const entry = fileURLToPath(import.meta.url)
const mode = process.argv[2]
if (mode === 'migrate' || mode === 'serve') {
  const fromServer = createRequire(join(process.cwd(), 'package.json'))
  if (mode === 'serve') {
    fromServer('./dist/src/main.js')
  } else {
    const { run } = fromServer('./dist/src/migration-helpers/run-all-migrations.js')
    try {
      const complete = await run()
      if (!complete) throw new Error('ToolJet migration lock unavailable')
      const { populateSampleData } = fromServer('./dist/scripts/populate-sample-db.js')
      await populateSampleData(process.env)
      process.exit(0)
    } catch (error) {
      console.error('[tooljet] migration failed', error)
      process.exit(1)
    }
  }
} else {
  if (mode || !process.env.ACDE_APP_DATA || !process.env.ACDE_APP_SOCKETS) throw new Error('Launch ToolJet through Dopame')
  await supervise({ runtime: join(dirname(entry), 'runtime'), entry, data: resolve(process.env.ACDE_APP_DATA),
    sockets: resolve(process.env.ACDE_APP_SOCKETS), port: Number(process.env.PORT || 3000) })
}
