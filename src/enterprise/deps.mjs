// Feature 3 - read real published app version metadata (data sources, ToolJet
// Database tables, structured query config) and derive dependencies and reverse
// lookups. Anything only visible inside a dynamic expression is 待核对.
const pendingPattern = /\{\{[^}]*\}\}/

// API version IDs are lower-case UUIDs. Other values cannot match the
// original strict comparison. NULL gives the same empty result in SQL.
function exactUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) ? value : null
}

async function publishedApps(pools, workspace, appId) {
  const byId = appId !== undefined
  // ToolJet CE records a release in apps.current_version_id and can leave
  // app_versions.status as DRAFT. The pointer matches the published viewer.
  const result = await pools.meta.query(`
    SELECT a.id AS app_id, v.id AS version_id, v.name AS version_name, 'PUBLISHED' AS status,
           COALESCE(v.app_name, a.name) AS app_name, v.published_at, a.slug
      FROM apps a JOIN app_versions v ON v.id=a.current_version_id AND v.app_id=a.id
     WHERE a.organization_id=$1${byId ? ' AND a.id=$2' : ''}
     ORDER BY COALESCE(v.app_name, a.name), v.name`, byId ? [workspace, exactUuid(appId)] : [workspace])
  return result.rows
}

async function draftVersions(pools, workspace, appId, versionId) {
  if (!appId) return []
  const byId = versionId !== undefined
  const result = await pools.meta.query(`
    SELECT a.id AS app_id, v.id AS version_id, v.name AS version_name
      FROM app_versions v JOIN apps a ON a.id=v.app_id
     WHERE a.organization_id=$1 AND a.id=$2 AND v.id IS DISTINCT FROM a.current_version_id
       AND v.status IS DISTINCT FROM 'PUBLISHED' AND NOT v.is_stub${byId ? ' AND v.id=$3' : ''}
     ORDER BY v.updated_at DESC`, byId ? [workspace, appId, exactUuid(versionId)] : [workspace, appId])
  return result.rows
}

async function withDependencies(pools, workspace, versions) {
  if (!versions.length) return []
  const ids = versions.map(app => app.version_id)
  const [sources, queries, tables] = await Promise.all([
    pools.meta.query(
      `SELECT id,name,type,kind,app_version_id FROM data_sources
        WHERE organization_id=$1 AND (app_version_id=ANY($2::uuid[]) OR app_version_id IS NULL)`, [workspace, ids]),
    pools.meta.query(
      `SELECT dq.app_version_id,dq.name,dq.data_source_id,dq.options
         FROM data_queries dq WHERE dq.app_version_id=ANY($1::uuid[])`, [ids]),
    pools.meta.query(
      `SELECT id,table_name FROM internal_tables WHERE organization_id=$1 AND deleted_at IS NULL`, [workspace]),
  ])
  const tableMap = new Map(tables.rows.map(table => [table.id, table.table_name]))
  const sourceMap = new Map(sources.rows.map(source => [source.id, source]))
  const byVersion = new Map(ids.map(id => [id, []]))
  for (const query of queries.rows) byVersion.get(query.app_version_id).push(query)
  return versions.map(app => ({
    ...app, dependencies: dependenciesFor(app.app_id, app.version_id, byVersion.get(app.version_id), sourceMap, tableMap),
  }))
}

function dependenciesFor(appId, versionId, queries, sourceMap, tableMap) {
  const dataSources = []
  const internalTables = []
  const structured = []
  const invalid = []
  const needsReview = []
  for (const query of queries) {
    const reference = { appId, versionId, query: query.name }
    const source = sourceMap.get(query.data_source_id)
    if (query.data_source_id && (!source || (source.app_version_id !== null && source.app_version_id !== versionId))) {
      invalid.push({ ...reference, kind: 'data_source', ref: query.data_source_id })
      continue
    }
    if (!source) continue
    dataSources.push({ id: source.id, name: source.name, type: source.type, kind: source.kind })
    structured.push({ ...reference, kind: 'data_source', ref: source.id, name: source.name })
    if (source.kind !== 'tooljetdb') continue
    const options = query.options || {}
    const joins = options.join_table?.joins || []
    const targets = [
      options.table_id, options.join_table?.from?.name,
      ...joins.flatMap(join => [
        join.table,
        ...(join.conditions?.conditionsList || []).flatMap(condition => [
          condition.leftField?.table, condition.rightField?.table,
        ]),
      ]),
    ]
    for (const id of new Set(targets.filter(value => typeof value === 'string' && value))) {
      if (pendingPattern.test(id)) {
        needsReview.push({ ...reference, kind: 'expression', ref: id, note: '动态表引用，待核对' })
      } else if (tableMap.has(id)) {
        internalTables.push({ id, name: tableMap.get(id), query: query.name })
        structured.push({ ...reference, kind: 'internal_table', ref: id, name: tableMap.get(id) })
      } else {
        invalid.push({ ...reference, kind: 'internal_table', ref: id })
      }
    }
  }
  const uniqueBy = (items, key) => [...new Map(items.map(item => [key(item), item])).values()]
  return {
    dataSources: uniqueBy(dataSources, item => item.id),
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

function assetIndex(apps) {
  const index = new Map()
  for (const app of apps) {
    const deps = app.dependencies
    const register = (kind, item) => {
      const key = kind + ':' + item.id
      if (!index.has(key)) index.set(key, { kind, id: item.id, name: item.name, usedBy: [] })
      index.get(key).usedBy.push({ appId: app.app_id, appName: app.app_name, versionId: app.version_id, versionName: app.version_name })
    }
    deps.dataSources.forEach(item => register('data_source', item))
    deps.internalTables.forEach(item => register('internal_table', item))
  }
  return [...index.values()]
}

export function dependencyRoutes(pools) {
  return async (ctx, path, method, body) => {
    const { workspace } = ctx
    if (path === '/deps/releases' && method === 'GET') return { apps: await publishedApps(pools, workspace) }
    if (method === 'GET' && ['/deps/apps', '/deps/assets', '/deps/invalid', '/deps/overview'].includes(path)) {
      const apps = await withDependencies(pools, workspace, await publishedApps(pools, workspace))
      if (path === '/deps/apps') return { apps }
      if (path === '/deps/assets') return { assets: assetIndex(apps) }
      const references = apps.flatMap(({ dependencies }) => [...dependencies.invalidReferences, ...dependencies.needsReview])
      return path === '/deps/invalid' ? { references } : { apps, assets: assetIndex(apps), references }
    }
    if (path === '/deps/drafts' && method === 'POST') {
      if (!ctx.actor.canPublish) throw Object.assign(new Error('Workspace admin or builder required'), { status: 403 })
      return { drafts: await draftVersions(pools, workspace, body?.appId) }
    }
    if (path === '/deps/snapshots' && method === 'GET') {
      const result = await pools.data.query(
        `SELECT * FROM dopame_ent.dependency_snapshots WHERE organization_id=$1 ORDER BY captured_at DESC`, [workspace])
      return { snapshots: result.rows.map(snapshotView) }
    }
    if (path === '/deps/snapshots' && method === 'POST') {
      if (!ctx.actor.canPublish) throw Object.assign(new Error('Workspace admin or builder required'), { status: 403 })
      const { appId, versionId, kind = 'draft', note = '' } = body || {}
      if (!appId || !versionId) throw Object.assign(new Error('appId and versionId are required'), { status: 400 })
      const choices = kind === 'published' ? await publishedApps(pools, workspace)
        : kind === 'draft' ? await draftVersions(pools, workspace, appId) : []
      const choice = choices.find(app => app.app_id === appId && app.version_id === versionId)
      if (!choice)
        throw Object.assign(new Error('Matching app version not found in this workspace'), { status: 404 })
      const [{ dependencies }] = await withDependencies(pools, workspace, [choice])
      const result = await pools.data.query(`
        INSERT INTO dopame_ent.dependency_snapshots
          (organization_id,app_id,app_version_id,kind,dependencies,note,captured_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [workspace, appId, versionId, kind, JSON.stringify(dependencies), note, ctx.actor.userId])
      return { snapshot: snapshotView(result.rows[0]) }
    }
    if (path === '/deps/impact' && method === 'POST') {
      if (!ctx.actor.canPublish) throw Object.assign(new Error('Workspace admin or builder required'), { status: 403 })
      const { appId, versionId } = body || {}
      if (!appId || !versionId) throw Object.assign(new Error('Select an app and a saved draft'), { status: 400 })
      const [current, drafts] = await Promise.all([
        publishedApps(pools, workspace, appId), draftVersions(pools, workspace, appId, versionId),
      ])
      const live = current.find(app => app.app_id === appId)
      const draft = drafts.find(app => app.version_id === versionId)
      if (!live || !draft) throw Object.assign(new Error('Published app or draft not found'), { status: 404 })
      const [{ dependencies: baseline }, { dependencies: target }] = await withDependencies(pools, workspace, [live, draft])
      return {
        appId,
        baseline: { appId, appVersionId: live.version_id, kind: 'published', dependencies: baseline },
        draft: { appId, appVersionId: draft.version_id, kind: 'draft', dependencies: target },
        current: { versionId: live.version_id, versionName: live.version_name },
        baselineSource: '当前发布版本',
        targetSource: draft.version_name,
        impact: diff(baseline, target),
      }
    }
    return null
  }
}
