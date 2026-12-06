// Feature 1 - reusable business models published over real ToolJet Database
// tables, with draft/publish versioning and per-app version pinning.
import { ident, transaction } from './db.mjs'

const view = row => ({
  id: row.id, name: row.name, description: row.description,
  sourceTableId: row.source_table_id, sourceTableName: row.source_table_name,
  fields: row.fields, filters: row.filters, metric: row.metric,
  status: row.status, version: row.version, publishedVersion: row.published_version,
  createdAt: row.created_at, updatedAt: row.updated_at,
})

const listModels = pools => async workspace => {
  const result = await pools.data.query(
    `SELECT * FROM dopame_ent.models WHERE organization_id=$1 ORDER BY name`, [workspace])
  return result.rows.map(view)
}

async function resolveSource(pools, workspace, tableId) {
  const table = await pools.meta.query(
    `SELECT id, table_name FROM internal_tables
      WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL`, [tableId, workspace])
  if (!table.rowCount) throw Object.assign(new Error('ToolJet Database table not found'), { status: 404 })
  return table.rows[0]
}

async function modelRows(pools, row, filters, def, version) {
  const schema = ident('workspace_' + row.organization_id)
  const table = ident(row.source_table_id)
  const fields = Array.isArray(def.fields) ? def.fields : []
  if (!fields.length) throw Object.assign(new Error('The model has no published fields'), { status: 409 })
  const allowed = new Set(fields.map(field => field.column))
  const filterable = new Set((def.filters || []).map(filter => filter.column))
  const clauses = []
  const params = []
  for (const filter of Array.isArray(filters) ? filters : []) {
    if (!filter || !allowed.has(filter.column) || !filterable.has(filter.column)) continue
    if (filter.value === undefined || filter.value === null || filter.value === '') continue
    params.push(filter.value)
    clauses.push(`${ident(filter.column)} = $${params.length}`)
  }
  const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : ''
  const columns = fields.map(field => ident(field.column)).join(', ')
  const order = allowed.has('id') ? ' ORDER BY id' : ''
  const result = await pools.data.query(
    `SELECT ${columns} FROM ${schema}.${table}${where}${order} LIMIT 200`, params)
  const metric = def.metric || {}
  let summary = null
  if (metric.column && allowed.has(metric.column)) {
    const aggregate = ['sum', 'avg', 'count', 'min', 'max'].includes(metric.aggregate) ? metric.aggregate : 'sum'
    const derived = await pools.data.query(
      `SELECT ${aggregate}(${ident(metric.column)}) AS value FROM ${schema}.${table}${where}`, params)
    summary = { name: metric.name, unit: metric.unit || '', aggregate, value: derived.rows[0]?.value ?? null }
  }
  return { fields, filters: def.filters || [], metric: summary, rows: result.rows, definitionVersion: version }
}

export function modelRoutes(pools, ensurePurchaseTable) {
  return async (ctx, path, method, body) => {
    const { actor, workspace } = ctx
    if (path === '/models' && method === 'GET')
      return { models: await listModels(pools)(workspace) }

    if (path === '/models/tables' && method === 'GET') {
      await ensurePurchaseTable(workspace)
      const result = await pools.meta.query(
        `SELECT id, table_name FROM internal_tables WHERE organization_id=$1 AND deleted_at IS NULL ORDER BY table_name`, [workspace])
      return { tables: result.rows }
    }

    if (path === '/models' && method === 'POST') {
      if (!actor.canPublish) throw Object.assign(new Error('Workspace admin or builder required'), { status: 403 })
      const { name, tableId } = body || {}
      if (!name || !tableId) throw Object.assign(new Error('name and tableId are required'), { status: 400 })
      const table = await resolveSource(pools, workspace, tableId)
      const columns = await pools.data.query(
        `SELECT column_name, data_type FROM information_schema.columns
          WHERE table_schema=$1 AND table_name=$2 AND table_name NOT LIKE 'pg_%' ORDER BY ordinal_position`,
        ['workspace_' + workspace, tableId])
      const fields = columns.rows.map(column => ({
        name: column.column_name, column: column.column_name,
        type: column.data_type, filterable: true,
      }))
      if (!fields.length) throw Object.assign(new Error('The source table has no fields'), { status: 409 })
      const purchases = fields.some(field => field.column === 'approved_amount' && field.type === 'numeric')
      const metric = purchases
        ? { name: '已批准金额', column: 'approved_amount', aggregate: 'sum', unit: 'CNY' }
        : { name: '记录数', column: fields[0].column, aggregate: 'count' }
      const definition = {
        fields,
        filters: fields.map(field => ({ column: field.column, label: field.name })),
        metric,
      }
      return transaction(pools.data, async client => {
        const result = await client.query(`
        INSERT INTO dopame_ent.models (organization_id,name,source_table_id,source_table_name,fields,filters,metric,created_by,version,status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,'draft') RETURNING *`,
        [workspace, name, table.id, table.table_name, JSON.stringify(definition.fields),
          JSON.stringify(definition.filters), JSON.stringify(definition.metric), actor.userId])
        await client.query(
          `INSERT INTO dopame_ent.model_versions (model_id,version,definition,status,created_by) VALUES ($1,1,$2,'draft',$3)`,
          [result.rows[0].id, JSON.stringify(definition), actor.userId])
        return { model: view(result.rows[0]) }
      })
    }

    const update = /^\/models\/([^/]+)\/(draft|publish)$/.exec(path)
    if (update && method === 'POST') {
      if (!actor.canPublish) throw Object.assign(new Error('Workspace admin or builder required'), { status: 403 })
      return transaction(pools.data, async client => {
        const current = await client.query(
          `SELECT * FROM dopame_ent.models WHERE id=$1 AND organization_id=$2 FOR UPDATE`, [update[1], workspace])
        if (!current.rowCount) throw Object.assign(new Error('Model not found'), { status: 404 })
        const row = current.rows[0]
        if (update[2] === 'publish') {
          const version = await client.query(
            `UPDATE dopame_ent.model_versions SET status='published' WHERE model_id=$1 AND version=$2 RETURNING definition`,
            [row.id, row.version])
          if (!version.rowCount) throw Object.assign(new Error('Draft definition is unavailable'), { status: 409 })
          await client.query(`
            UPDATE dopame_ent.models SET status='published', published_version=$1, published_definition=$2, updated_at=now()
             WHERE id=$3`, [row.version, JSON.stringify(version.rows[0].definition), row.id])
          return { model: { ...view(row), status: 'published', publishedVersion: row.version } }
        }
        const next = row.version + 1
        const definition = { fields: body?.fields ?? row.fields, filters: body?.filters ?? row.filters, metric: body?.metric ?? row.metric }
        const previous = new Map(row.fields.map(field => [field.column, field.type]))
        const selected = new Map(Array.isArray(definition.fields) ? definition.fields.map(field => [field?.column, field?.type]) : [])
        const numeric = ['smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision']
        const metric = definition.metric
        if (!selected.size || [...selected].some(([column, type]) => !column || !previous.has(column) || previous.get(column) !== type)
            || !Array.isArray(definition.filters) || definition.filters.some(filter => !selected.has(filter?.column))
            || (metric?.column && (!selected.has(metric.column) || !['sum', 'avg', 'count', 'min', 'max'].includes(metric.aggregate)
              || (['sum', 'avg'].includes(metric.aggregate) && !numeric.includes(selected.get(metric.column))))))
          throw Object.assign(new Error('Fields, filters or metric are invalid for this model'), { status: 400 })
        await client.query(
          `INSERT INTO dopame_ent.model_versions (model_id,version,definition,status,created_by) VALUES ($1,$2,$3,'draft',$4)`,
          [row.id, next, JSON.stringify(definition), actor.userId])
        await client.query(
          `UPDATE dopame_ent.models SET version=$1, fields=$2, filters=$3, metric=$4, status='draft', updated_at=now() WHERE id=$5`,
          [next, JSON.stringify(definition.fields), JSON.stringify(definition.filters), JSON.stringify(definition.metric), row.id])
        return { model: { ...view(row), version: next, status: 'draft', ...definition } }
      })
    }

    const bind = /^\/models\/([^/]+)\/bind$/.exec(path)
    if (bind && method === 'POST') {
      if (!actor.canPublish) throw Object.assign(new Error('Workspace admin or builder required'), { status: 403 })
      const { appId } = body || {}
      if (!appId) throw Object.assign(new Error('appId is required'), { status: 400 })
      const owned = await pools.meta.query(
        `SELECT v.id FROM apps a JOIN app_versions v ON v.id=a.current_version_id
          WHERE a.id=$1 AND a.organization_id=$2 AND v.status='PUBLISHED'`, [appId, workspace])
      if (!owned.rowCount) throw Object.assign(new Error('App not found in workspace'), { status: 404 })
      const model = await pools.data.query(
        `SELECT * FROM dopame_ent.models WHERE id=$1 AND organization_id=$2 AND published_version IS NOT NULL`, [bind[1], workspace])
      if (!model.rowCount) throw Object.assign(new Error('Published model not found'), { status: 404 })
      await pools.data.query(`
        INSERT INTO dopame_ent.app_model_bindings (organization_id,model_id,app_id,app_version_id,bound_version,bound_by)
        VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (organization_id,model_id,app_id) DO UPDATE
          SET bound_version=EXCLUDED.bound_version, app_version_id=EXCLUDED.app_version_id,
              bound_by=EXCLUDED.bound_by, bound_at=now()`,
        [workspace, bind[1], appId, owned.rows[0].id, model.rows[0].published_version, actor.userId])
      return { boundVersion: model.rows[0].published_version }
    }

    const bindings = /^\/models\/([^/]+)\/bindings$/.exec(path)
    if (bindings && method === 'GET') {
      const result = await pools.data.query(
        `SELECT app_id, app_version_id, bound_version, bound_at FROM dopame_ent.app_model_bindings
          WHERE organization_id=$1 AND model_id=$2 ORDER BY bound_at`, [workspace, bindings[1]])
      return { bindings: result.rows }
    }

    const upgrade = /^\/models\/([^/]+)\/upgrade$/.exec(path)
    if (upgrade && method === 'POST') {
      if (!actor.canPublish) throw Object.assign(new Error('Workspace admin or builder required'), { status: 403 })
      const model = await pools.data.query(
        `SELECT published_version FROM dopame_ent.models WHERE id=$1 AND organization_id=$2 AND published_version IS NOT NULL`, [upgrade[1], workspace])
      if (!model.rowCount) throw Object.assign(new Error('Published model not found'), { status: 404 })
      await pools.data.query(
        `UPDATE dopame_ent.app_model_bindings SET bound_version=$1, bound_at=now()
          WHERE organization_id=$2 AND model_id=$3`, [model.rows[0].published_version, workspace, upgrade[1]])
      return { boundVersion: model.rows[0].published_version }
    }

    const query = /^\/models\/([^/]+)\/query$/.exec(path)
    if (query && method === 'POST') {
      const result = await pools.data.query(
        `SELECT * FROM dopame_ent.models WHERE id=$1 AND organization_id=$2`, [query[1], workspace])
      if (!result.rowCount) throw Object.assign(new Error('Model not found'), { status: 404 })
      let version = null
      const appId = ctx.release?.id || body?.appId
      if (!ctx.release && !actor.canPublish)
        throw Object.assign(new Error('Open a bound published application to read this model'), { status: 403 })
      if (appId) {
        const binding = await pools.data.query(
          `SELECT bound_version FROM dopame_ent.app_model_bindings
            WHERE organization_id=$1 AND model_id=$2 AND app_id=$3
              AND ($4::uuid IS NULL OR app_version_id=$4)`, [workspace, query[1], appId, ctx.release?.version_id || null])
        version = binding.rows[0]?.bound_version
        if (!version) throw Object.assign(new Error('App is not bound to this model'), { status: 409 })
      }
      const row = result.rows[0]
      // An app-bound query is pinned to its bound version even when the model
      // currently has a newer draft. This is the core of the version contract.
      const pinnedVersion = version || row.published_version
      if (!pinnedVersion) throw Object.assign(new Error('Publish the model before running queries'), { status: 409 })
      const snapshot = await pools.data.query(
        `SELECT definition FROM dopame_ent.model_versions WHERE model_id=$1 AND version=$2 AND status='published'`, [row.id, pinnedVersion])
      const pinned = snapshot.rows[0]?.definition
      if (!pinned) throw Object.assign(new Error('The published definition is unavailable'), { status: 409 })
      return modelRows(pools, row, body?.filters || [], pinned, pinnedVersion)
    }
    return null
  }
}
