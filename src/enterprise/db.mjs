// Enterprise control plane. Everything is stored in the bundled PostgreSQL:
// reads of ToolJet metadata use tooljet_ce, all enterprise state and business
// rows use tooljet_db so approval + business updates share one transaction.
import pg from 'pg'
import { randomUUID } from 'node:crypto'

export const ident = value => '"' + String(value).replace(/"/g, '""') + '"'
export const literal = value => pg.escapeLiteral(String(value))

function pool(config) {
  const client = new pg.Pool({ ...config, max: 6, connectionTimeoutMillis: 45_000, idleTimeoutMillis: 30000 })
  client.on('error', () => {})
  return client
}

export function enterprisePools(env) {
  const host = env.PG_HOST
  const port = Number(env.PG_PORT || 5432)
  const meta = pool({ host, port, user: env.PG_USER, password: env.PG_PASS, database: env.PG_DB })
  const data = pool({ host, port, user: env.TOOLJET_DB_USER, password: env.TOOLJET_DB_PASS, database: env.TOOLJET_DB })
  return { meta, data, close: async () => { await Promise.all([meta.end(), data.end()]) } }
}

export async function transaction(pool, run) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await run(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

const CONTROL_SCHEMA = `
CREATE SCHEMA IF NOT EXISTS dopame_ent;

CREATE TABLE IF NOT EXISTS dopame_ent.models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  source_table_id uuid NOT NULL,
  source_table_name text NOT NULL,
  fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  filters jsonb NOT NULL DEFAULT '[]'::jsonb,
  metric jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft',
  version integer NOT NULL DEFAULT 1,
  published_version integer,
  published_definition jsonb,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);

CREATE TABLE IF NOT EXISTS dopame_ent.model_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id uuid NOT NULL REFERENCES dopame_ent.models(id) ON DELETE CASCADE,
  version integer NOT NULL,
  definition jsonb NOT NULL,
  status text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (model_id, version)
);

CREATE TABLE IF NOT EXISTS dopame_ent.app_model_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  model_id uuid NOT NULL REFERENCES dopame_ent.models(id) ON DELETE CASCADE,
  app_id uuid NOT NULL,
  app_version_id uuid,
  bound_version integer NOT NULL,
  bound_by uuid,
  bound_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, model_id, app_id)
);

CREATE TABLE IF NOT EXISTS dopame_ent.workflow_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  model_id uuid,
  request_no text NOT NULL,
  applicant_id uuid NOT NULL,
  applicant text NOT NULL,
  amount numeric(14,2) NOT NULL,
  currency text NOT NULL DEFAULT 'CNY',
  status text NOT NULL DEFAULT 'pending',
  approver_id uuid NOT NULL,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, request_no)
);

ALTER TABLE dopame_ent.workflow_instances
  ADD COLUMN IF NOT EXISTS business_table_id uuid,
  ADD COLUMN IF NOT EXISTS business_row_id integer;

CREATE TABLE IF NOT EXISTS dopame_ent.approval_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  instance_id uuid NOT NULL REFERENCES dopame_ent.workflow_instances(id) ON DELETE CASCADE,
  assignee_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);

CREATE TABLE IF NOT EXISTS dopame_ent.approval_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  instance_id uuid NOT NULL REFERENCES dopame_ent.workflow_instances(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dopame_ent.dependency_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  app_id uuid NOT NULL,
  app_version_id uuid NOT NULL,
  kind text NOT NULL,
  dependencies jsonb NOT NULL,
  note text NOT NULL DEFAULT '',
  captured_by uuid,
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dopame_ent.offline_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_submission_id text NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  app_id text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'synced',
  created_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz,
  UNIQUE (organization_id, user_id, app_id, client_submission_id)
);

CREATE INDEX IF NOT EXISTS idx_workflow_instances_parties ON dopame_ent.workflow_instances (organization_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_approval_tasks_assignee ON dopame_ent.approval_tasks (organization_id, assignee_id, status);
CREATE INDEX IF NOT EXISTS idx_approval_history_instance ON dopame_ent.approval_history (organization_id, instance_id, created_at, id);
`

export async function bootstrapControl(pools) {
  await pools.data.query(CONTROL_SCHEMA)
  // Idempotent forward migration for installations created before app_id was a
  // free-form identifier (a ToolJet app id or the console identifier).
  await pools.data.query(`ALTER TABLE dopame_ent.offline_submissions ALTER COLUMN app_id TYPE text USING app_id::text`)
  // The ToolJet editor can already be saving changes while this service starts.
  // Each concurrent build must run in its own transaction. PostgreSQL leaves
  // an invalid index behind if a build is interrupted during window shutdown.
  const indexes = [
    ['dopame_idx_apps_org', 'apps', 'organization_id'],
    ['dopame_idx_sources_org_version', 'data_sources', 'organization_id, app_version_id'],
    ['dopame_idx_queries_version', 'data_queries', 'app_version_id'],
  ]
  const { rows } = await pools.meta.query(`
    SELECT c.relname AS name, t.relname AS table_name, i.indisvalid AS valid
      FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid
     WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1::name[])`, [indexes.map(([name]) => name)])
  for (const [name, table, columns] of indexes) {
    const found = rows.find(row => row.name === name && row.table_name === table)
    if (found?.valid) continue
    if (found) await pools.meta.query(`DROP INDEX CONCURRENTLY IF EXISTS public.${ident(name)}`)
    await pools.meta.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${ident(name)} ON public.${ident(table)} (${columns})`)
  }
}

// Create a genuine ToolJet Database table (the purchase requisition business
// table) the same way ToolJet registers an internal table. Physical rows live
// in tooljet_db under workspace_<orgId>. Metadata lives in tooljet_ce.
async function provisionedPurchaseTable(meta, data, organizationId) {
  const { rows: [table] } = await meta.query(`
    SELECT t.id, t.configurations,
           (EXISTS (SELECT 1 FROM internal_table_relations WHERE id=t.id)
            OR NOT EXISTS (SELECT 1 FROM app_environments WHERE organization_id=$1)
            OR NOT EXISTS (SELECT 1 FROM organization_git_sync_branches WHERE organization_id=$1 AND is_default)) AS linked
      FROM internal_tables t
     WHERE t.organization_id=$1 AND t.table_name='purchase_requests' AND t.deleted_at IS NULL LIMIT 1`, [organizationId])
  const columns = table?.configurations?.columns?.column_names
  if (!table?.linked || !columns) return null
  const schema = 'workspace_' + organizationId
  const { rows: [access] } = await data.query(`
    SELECT has_table_privilege(r.oid, c.oid, 'SELECT') AND has_table_privilege(r.oid, c.oid, 'INSERT')
       AND has_table_privilege(r.oid, c.oid, 'UPDATE') AND has_table_privilege(r.oid, c.oid, 'DELETE') AS ready
      FROM pg_roles r, pg_class c WHERE r.rolname=$1 AND c.oid=to_regclass($2)`,
    ['user_' + organizationId, businessTable(organizationId, table.id)])
  return access?.ready ? { tableId: table.id, schema, tableName: 'purchase_requests', columns } : null
}

export async function ensurePurchaseTable(pools, organizationId) {
  const existing = await provisionedPurchaseTable(pools.meta, pools.data, organizationId)
  if (existing) return existing
  return transaction(pools.data, async data => {
    await data.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, ['dopame-purchase:' + organizationId])
    // Another window may have finished provisioning while this one waited.
    const ready = await provisionedPurchaseTable(pools.meta, data, organizationId)
    if (ready) return ready
    const meta = await pools.meta.query(
      `SELECT id,configurations FROM internal_tables WHERE organization_id=$1 AND table_name='purchase_requests' AND deleted_at IS NULL LIMIT 1`,
      [organizationId])
    let tableId = meta.rows[0]?.id
    const names = ['id', 'request_no', 'applicant', 'amount', 'currency', 'status', 'approved_amount', 'approver', 'note', 'created_at']
    const columns = meta.rows[0]?.configurations?.columns?.column_names ||
      Object.fromEntries(names.map(name => [name, randomUUID()]))
    const configuration = { columns: { column_names: columns, configurations: Object.fromEntries(Object.values(columns).map(id => [id, {}])) } }
    if (!tableId) {
      tableId = randomUUID()
      const coRelation = randomUUID()
      await pools.meta.query(
        `INSERT INTO internal_tables (id, organization_id, table_name, configurations, co_relation_id)
         VALUES ($1,$2,'purchase_requests',$3,$4) ON CONFLICT (id) DO NOTHING`,
        [tableId, organizationId, JSON.stringify(configuration), coRelation])
    }
    const schemaName = 'workspace_' + organizationId
    await data.query(`CREATE SCHEMA IF NOT EXISTS ${ident(schemaName)}`)
    await data.query(`
      CREATE TABLE IF NOT EXISTS ${ident(schemaName)}.${ident(tableId)} (
        id serial PRIMARY KEY,
        request_no text NOT NULL,
        applicant text NOT NULL,
        amount numeric(14,2) NOT NULL,
        currency text NOT NULL DEFAULT 'CNY',
        status text NOT NULL DEFAULT 'submitted',
        approved_amount numeric(14,2) NOT NULL DEFAULT 0,
        approver text NOT NULL DEFAULT '',
        note text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      )`)
    const roleName = 'user_' + organizationId
    const role = await data.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [roleName])
    if (!role.rowCount) await data.query(`CREATE ROLE ${ident(roleName)} LOGIN`)
    await data.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${ident(schemaName)}.${ident(tableId)} TO ${ident(roleName)}`)

    // Attach the table to the development environment so ToolJet queries it.
    const env = await pools.meta.query(
      `SELECT id FROM app_environments WHERE organization_id=$1 ORDER BY priority LIMIT 1`, [organizationId])
    const branch = await pools.meta.query(
      `SELECT id FROM organization_git_sync_branches WHERE organization_id=$1 AND is_default=true LIMIT 1`, [organizationId])
    if (env.rows[0] && branch.rows[0]) {
      await pools.meta.query(`
        INSERT INTO internal_table_relations (id, internal_table_id, environment_id, branch_id, configurations)
        VALUES ($1,$1,$2,$3,$4) ON CONFLICT (id) DO NOTHING`,
        [tableId, env.rows[0].id, branch.rows[0].id, JSON.stringify(configuration)])
    }
    return { tableId, schema: schemaName, tableName: 'purchase_requests', columns }
  })
}

export function businessTable(organizationId, tableId) {
  return ident('workspace_' + organizationId) + '.' + ident(tableId)
}
