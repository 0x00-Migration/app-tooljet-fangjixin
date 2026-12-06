// Feature 3 - read real published app version metadata (data sources, ToolJet
// Database tables, structured query config) and derive dependencies and reverse
// lookups. Anything only visible inside a dynamic expression is 待核对.
const pendingPattern = /\{\{[^}]*\}\}/
const identifierPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

async function publishedApps(pools, workspace) {
  const result = await pools.meta.query(`
    SELECT a.id AS app_id, v.id AS version_id, v.name AS version_name, v.status,
           COALESCE(v.app_name, a.name) AS app_name, v.published_at, a.slug
      FROM apps a JOIN app_versions v ON v.id=a.current_version_id
     WHERE a.organization_id=$1 AND v.status='PUBLISHED'
     ORDER BY COALESCE(v.app_name, a.name), v.name`, [workspace])
  return result.rows
}

// Build a dependency set from real metadata rows for one app version.
async function collect(pools, workspace, appId, versionId) {
  const [sources, queries, tables] = await Promise.all([
    pools.meta.query(
      `SELECT id,name,type,kind FROM data_sources WHERE organization_id=$1 AND (app_version_id=$2 OR app_version_id IS NULL)`,
      [workspace, versionId]),
    pools.meta.query(
      `SELECT dq.id,dq.name,dq.data_source_id,dq.options
         FROM data_queries dq WHERE dq.app_version_id=$1`, [versionId]),
    pools.meta.query(
      `SELECT id,table_name FROM internal_tables WHERE organization_id=$1 AND deleted_at IS NULL`, [workspace]),
  ])
  const tableMap = new Map(tables.rows.map(table => [table.id, table.table_name]))
  const sourceMap = new Map(sources.rows.map(source => [source.id, source]))
  const dataSources = sources.rows.map(source => ({
    id: source.id, name: source.name, type: source.type, kind: source.kind,
  }))
  const internalTables = []
  const structured = []
  const invalid = []
  const needsReview = []
  for (const query of queries.rows) {
    const options = query.options || {}
    let source = sourceMap.get(query.data_source_id)
    if (query.data_source_id && !source) {
      invalid.push({ appId, versionId, query: query.name, kind: 'data_source', ref: query.data_source_id })
    }
    if (source) structured.push({ appId, versionId, query: query.name, kind: 'data_source', ref: source.id, name: source.name })
    const tableId = options.table_id
    if (tableId) {
      if (tableMap.has(tableId)) {
        internalTables.push({ id: tableId, name: tableMap.get(tableId), query: query.name })
        structured.push({ appId, versionId, query: query.name, kind: 'internal_table', ref: tableId, name: tableMap.get(tableId) })
      } else {
        invalid.push({ appId, versionId, query: query.name, kind: 'internal_table', ref: tableId })
      }
    }
    // Expression-only references cannot be resolved statically.
    const expression = JSON.stringify(options)
    if (pendingPattern.test(expression)) {
      for (const candidate of expression.match(identifierPattern) || []) {
        if (tableMap.has(candidate) || sourceMap.has(candidate)) continue
        needsReview.push({ appId, versionId, query: query.name, kind: 'expression', ref: candidate, note: '动态表达式引用，待核对' })
      }
    }
  }
  const uniqueBy = (items, key) => [...new Map(items.map(item => [key(item), item])).values()]
  return {
    dataSources,
    internalTables: uniqueBy(internalTables, item => item.id),
    structuredConfig: uniqueBy(structured, item => `${item.kind}:${item.ref}:${item.query}`),
    invalidReferences: invalid,
    needsReview: uniqueBy(needsReview, item => `${item.query}:${item.ref}`),
  }
}

const snapshotView = row => ({
  id: row.id, appId: row.app_id, appVersionId: row.app_version_id, kind: row.kind,
  note: row.note, capturedAt: row.captured_at, dependencies: row.dependencies,
})

function diff(before, after) {
  const key = item => `${item.kind}:${item.ref}`
  const from = new Map((before?.structuredConfig || []).map(item => [key(item), item]))
  const to = new Map((after?.structuredConfig || []).map(item => [key(item), item]))
  const added = [...to.values()].filter(item => !from.has(key(item)))
  const removed = [...from.values()].filter(item => !to.has(key(item)))
  return {
    added, removed,
    invalid: after?.invalidReferences || [],
    needsReview: after?.needsReview || [],
  }
}

export function dependencyRoutes(pools) {
  return async (ctx, path, method, body) => {
    const { workspace } = ctx
    if (path === '/deps/apps' && method === 'GET') {
      const apps = await publishedApps(pools, workspace)
      const result = []
      for (const app of apps) result.push({ ...app, dependencies: await collect(pools, workspace, app.app_id, app.version_id) })
      return { apps: result }
    }
    if (path === '/deps/assets' && method === 'GET') {
      const apps = await publishedApps(pools, workspace)
      const index = new Map()
      for (const app of apps) {
        const deps = await collect(pools, workspace, app.app_id, app.version_id)
        const register = (kind, item) => {
          const key = kind + ':' + item.id
          if (!index.has(key)) index.set(key, { kind, id: item.id, name: item.name, usedBy: [] })
          index.get(key).usedBy.push({ appId: app.app_id, appName: app.app_name, versionId: app.version_id, versionName: app.version_name })
        }
        deps.dataSources.forEach(item => register('data_source', item))
        deps.internalTables.forEach(item => register('internal_table', item))
      }
      return { assets: [...index.values()] }
    }
    if (path === '/deps/invalid' && method === 'GET') {
      const apps = await publishedApps(pools, workspace)
      const invalid = []
      for (const app of apps) {
        const deps = await collect(pools, workspace, app.app_id, app.version_id)
        invalid.push(...deps.invalidReferences, ...deps.needsReview)
      }
      return { references: invalid }
    }
    if (path === '/deps/snapshots' && method === 'GET') {
      const result = await pools.data.query(
        `SELECT * FROM dopame_ent.dependency_snapshots WHERE organization_id=$1 ORDER BY captured_at DESC`, [workspace])
      return { snapshots: result.rows.map(snapshotView) }
    }
    if (path === '/deps/snapshots' && method === 'POST') {
      const { appId, versionId, kind = 'draft', note = '' } = body || {}
      if (!appId || !versionId) throw Object.assign(new Error('appId and versionId are required'), { status: 400 })
      const owned = await pools.meta.query(
        `SELECT v.id FROM app_versions v JOIN apps a ON a.id=v.app_id
          WHERE v.id=$1 AND v.app_id=$2 AND a.organization_id=$3`, [versionId, appId, workspace])
      if (!owned.rowCount) throw Object.assign(new Error('App version not found in workspace'), { status: 404 })
      const dependencies = await collect(pools, workspace, appId, versionId)
      const result = await pools.data.query(`
        INSERT INTO dopame_ent.dependency_snapshots
          (organization_id,app_id,app_version_id,kind,dependencies,note,captured_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [workspace, appId, versionId, kind, JSON.stringify(dependencies), note, ctx.actor.userId])
      return { snapshot: snapshotView(result.rows[0]) }
    }
    if (path === '/deps/impact' && method === 'POST') {
      const { appId } = body || {}
      if (!appId) throw Object.assign(new Error('appId is required'), { status: 400 })
      const snapshots = await pools.data.query(`
        SELECT * FROM dopame_ent.dependency_snapshots
         WHERE organization_id=$1 AND app_id=$2 ORDER BY captured_at DESC`, [workspace, appId])
      const draft = snapshots.rows.find(row => row.kind === 'draft')
      const published = snapshots.rows.find(row => row.kind === 'published')
      const current = await publishedApps(pools, workspace)
      const live = current.find(app => app.app_id === appId)
      const baselineDependencies = published?.dependencies || live?.dependencies || {}
      const targetDependencies = draft?.dependencies || baselineDependencies
      const impact = diff(baselineDependencies, targetDependencies)
      return {
        appId,
        baseline: published ? snapshotView(published) : (live ? {
          appId: live.app_id, appVersionId: live.version_id,
          kind: 'published-live', capturedAt: live.published_at,
          dependencies: baselineDependencies,
        } : null),
        draft: draft ? snapshotView(draft) : null,
        current: live ? { versionId: live.version_id, versionName: live.version_name } : null,
        baselineSource: published ? 'saved-published-snapshot' : 'live-published-version',
        targetSource: draft ? 'saved-draft-snapshot' : 'live-published-version',
        impact,
      }
    }
    // Seed an invalid reference in a published app version for acceptance testing.
    if (path === '/deps/test-invalid' && method === 'POST') {
      if (!ctx.actor.isAdmin) throw Object.assign(new Error('Workspace admin required'), { status: 403 })
      const { appId, versionId, queryName } = body || {}
      const missing = '00000000-0000-0000-0000-' + String(Date.now()).padStart(12, '0').slice(-12)
      const options = { operation: 'list_rows', table_id: missing }
      const result = await pools.meta.query(`
        INSERT INTO data_queries (id,name,data_source_id,app_version_id,options)
        VALUES (gen_random_uuid(),$1,$2,$3,$4) RETURNING id`,
        [queryName || 'brokenReferenceTest', null, versionId, JSON.stringify(options)])
      return { queryId: result.rows[0].id, missingTableId: missing, appId }
    }
    // Seed a real dependency as a test fixture so the impact preview can show
    // an added structured reference without driving the upstream editor.
    if (path === '/deps/test-dependency' && method === 'POST') {
      if (!ctx.actor.isAdmin) throw Object.assign(new Error('Workspace admin required'), { status: 403 })
      const { appId, versionId, queryName, tableId } = body || {}
      let target = tableId
      if (!target) {
        const table = await pools.meta.query(`
          SELECT id FROM internal_tables
           WHERE organization_id=$1 AND deleted_at IS NULL AND table_name='purchase_requests'
           ORDER BY created_at DESC LIMIT 1`, [workspace])
        target = table.rows[0]?.id
      }
      if (!target) throw Object.assign(new Error('No ToolJet Database table available'), { status: 400 })
      const source = await pools.meta.query(`
        SELECT id FROM data_sources
         WHERE organization_id=$1 AND (app_version_id=$2 OR app_version_id IS NULL)
           AND (kind::text ILIKE '%tooljet%' OR type::text ILIKE '%tooljet%' OR name::text ILIKE '%tooljet%')
         LIMIT 1`, [workspace, versionId])
      const result = await pools.meta.query(`
        INSERT INTO data_queries (id,name,data_source_id,app_version_id,options)
        VALUES (gen_random_uuid(),$1,$2,$3,$4) RETURNING id`,
        [queryName || 'addedDependencyTest', source.rows[0]?.id || null, versionId,
          JSON.stringify({ operation: 'list_rows', table_id: target })])
      return { queryId: result.rows[0].id, tableId: target, appId, versionId }
    }
    // Seed an expression-only reference that cannot be resolved statically.
    if (path === '/deps/test-expression' && method === 'POST') {
      if (!ctx.actor.isAdmin) throw Object.assign(new Error('Workspace admin required'), { status: 403 })
      const { appId, versionId, queryName } = body || {}
      const candidate = '00000000-0000-0000-0000-' + String(Date.now() + 1).padStart(12, '0').slice(-12)
      const options = { operation: 'list_rows', table_id: '{{ \'' + candidate + '\' }}' }
      const result = await pools.meta.query(`
        INSERT INTO data_queries (id,name,data_source_id,app_version_id,options)
        VALUES (gen_random_uuid(),$1,$2,$3,$4) RETURNING id`,
        [queryName || 'expressionReviewTest', null, versionId, JSON.stringify(options)])
      return { queryId: result.rows[0].id, expressionRef: candidate, appId, versionId }
    }
    return null
  }
}
