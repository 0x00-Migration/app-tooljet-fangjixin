// Enterprise control plane. Everything is stored in the bundled PostgreSQL:
// reads of ToolJet metadata use tooljet_ce, all enterprise state and business
// rows use tooljet_db so approval + business updates share one transaction.
import pg from 'pg'
import { randomUUID } from 'node:crypto'

export const ident = value => '"' + String(value).replace(/"/g, '""') + '"'
export const literal = value => pg.escapeLiteral(String(value))

function pool(config) {
  const client = new pg.Pool({ ...config, max: 6, connectionTimeoutMillis: 3000, idleTimeoutMillis: 30000 })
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
`

export async function bootstrapControl(pools) {
  await pools.data.query(CONTROL_SCHEMA)
  // Idempotent forward migration for installations created before app_id was a
  // free-form identifier (a ToolJet app id or the console identifier).
  await pools.data.query(`ALTER TABLE dopame_ent.offline_submissions ALTER COLUMN app_id TYPE text USING app_id::text`)
}

// Create a genuine ToolJet Database table (the purchase requisition business
// table) the same way ToolJet registers an internal table. Physical rows live
// in tooljet_db under workspace_<orgId>. Metadata lives in tooljet_ce.
export async function ensurePurchaseTable(pools, organizationId) {
  const meta = await pools.meta.query(
    `SELECT id FROM internal_tables WHERE organization_id=$1 AND table_name='purchase_requests' AND deleted_at IS NULL LIMIT 1`,
    [organizationId])
  let tableId = meta.rows[0]?.id
  const columns = {
    id: randomUUID(), request_no: randomUUID(), applicant: randomUUID(),
    amount: randomUUID(), currency: randomUUID(), status: randomUUID(),
    approved_amount: randomUUID(), approver: randomUUID(), note: randomUUID(),
    created_at: randomUUID(),
  }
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
  await pools.data.query(`CREATE SCHEMA IF NOT EXISTS ${ident(schemaName)}`)
  await pools.data.query(`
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
  const role = await pools.data.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [roleName])
  if (!role.rowCount) await pools.data.query(`CREATE ROLE ${ident(roleName)} LOGIN`)
  for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE'])
    await pools.data.query(`GRANT ${privilege} ON ${ident(schemaName)}.${ident(tableId)} TO ${ident(roleName)}`)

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
}

export function businessTable(organizationId, tableId) {
  return ident('workspace_' + organizationId) + '.' + ident(tableId)
}
