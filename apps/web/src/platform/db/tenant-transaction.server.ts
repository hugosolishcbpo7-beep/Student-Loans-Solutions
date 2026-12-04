export type SqlQueryResult<Row> = { rows: Row[]; rowCount: number | null };
export interface SqlExecutor {
  query<Row = Record<string, unknown>>(statement: string, parameters?: readonly unknown[]): Promise<SqlQueryResult<Row>>;
}
export interface SqlTransactionClient extends SqlExecutor { release(): void }
export interface SqlConnectionPool { connect(): Promise<SqlTransactionClient> }
export type TenantTransactionScope = { tenantId: string; actorId: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isPlatformUuid = (value: string): boolean => UUID_PATTERN.test(value);

export const withTransaction = async <Result>(
  pool: SqlConnectionPool,
  work: (client: SqlTransactionClient) => Promise<Result>,
): Promise<Result> => {
  const client = await pool.connect();
  let open = false;
  try {
    await client.query('BEGIN');
    open = true;
    const result = await work(client);
    await client.query('COMMIT');
    open = false;
    return result;
  } catch (error) {
    if (open) {
      try { await client.query('ROLLBACK'); }
      catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Transaction failed and rollback also failed.');
      }
    }
    throw error;
  } finally {
    client.release();
  }
};

export const withTenantTransaction = async <Result>(
  pool: SqlConnectionPool,
  scope: TenantTransactionScope,
  work: (client: SqlTransactionClient) => Promise<Result>,
): Promise<Result> => {
  if (!isPlatformUuid(scope.tenantId)) throw new TypeError('A valid tenant ID is required.');
  if (!isPlatformUuid(scope.actorId)) throw new TypeError('A valid authenticated actor ID is required.');
  return withTransaction(pool, async (client) => {
    await client.query(
      "SELECT set_config('app.tenant_id', $1, true), set_config('app.actor_id', $2, true)",
      [scope.tenantId, scope.actorId],
    );
    return work(client);
  });
};

/** Sets only the authenticated actor context for identity operations that are not tenant-bound. */
export const withActorTransaction = async <Result>(
  pool: SqlConnectionPool,
  actorId: string,
  work: (client: SqlTransactionClient) => Promise<Result>,
): Promise<Result> => {
  if (!isPlatformUuid(actorId)) throw new TypeError('A valid authenticated actor ID is required.');
  return withTransaction(pool, async (client) => {
    await client.query(
      "SELECT set_config('app.actor_id', $1, true)",
      [actorId],
    );
    return work(client);
  });
};
