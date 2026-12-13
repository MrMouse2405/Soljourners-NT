# Better Auth with Couch Mouse

Requires Bun 1.4.3 or newer. Import this adapter only from server code.

Use a dedicated CouchDB database. At deployment run
`await prepareAuthDatabase(client, 'site_auth', authOptions)` to create the
database and indexes. Use database-scoped credentials in the application.

```ts
import { betterAuth } from 'better-auth';
import { CouchMouse } from 'couch-mouse';
import { couchMouseAdapter } from '@soljourners/better-auth-couchmouse';

const client = await CouchMouse.connect({ url, username, password });
const auth = betterAuth({
	database: couchMouseAdapter(client, 'site_auth'),
	emailAndPassword: { enabled: true }
});
```

Keep the client open while serving requests and `close()` it at shutdown.
Better Auth resolves relations with follow-up queries. Serial IDs use one
revision-checked counter per model; gaps are possible. Required fields can
use indexed sorting. Optional or unindexed sorts scan matches, keeping the
requested window plus one page in memory.

**Transactions are disabled.** One-time consumption and increments check the
document revision and recheck the predicate on conflict. Bulk changes can
partially succeed. Unique fields use separate `unique:` claim documents so
concurrent inserts contend for the same ID. A crash between writes can leave
a stale claim.

## Logging

Configure the `better-auth-couchmouse` LogTape category in the host app
([example](../couch-mouse/README.md#logging)). `info` reports adapter readiness,
index setup and claim repair counts. Failed startup repair and cleanup errors
are logged at `error`. Enable `debug` for duplicate reservations and in-memory
sorts. Logs omit user data, query filters, claim keys and record IDs.

## Startup repair

For a single writer with a provisioned database, enable automatic repair
before serving traffic:

```ts
const database = couchMouseAdapter(client, 'site_auth', { repairOnStartup: true });
const auth = betterAuth({ database });
await auth.$context;
await database.ready();
```

The adapter scans all rows and claims once per factory using Better Auth's
schema. Operations wait for repair even if you omit `ready()`. Await it to
get the repair counts and surface startup errors. If repair fails, operations
stay blocked until you fix the cause and restart.

This option defaults to off. It does not lock other writers. During rolling
deployments or overlapping restarts, use an offline maintenance window instead:
repair could delete another process's in-progress registration claim.

## Offline recovery

Stop all writers and wait for in-flight requests to finish. Use
`repairUniqueClaims(client, 'site_auth', { options: authOptions })` to count
missing and stale claims. Pass `apply: true` alongside `options` to rebuild
missing claims and delete stale ones, then rerun the dry run. Duplicate rows
and conflicting owners require manual resolution. Always supply the same
model names, field mappings and plugins as the application.

For the default schema only, set `COUCHDB_URL`, `COUCHDB_USER`,
`COUCHDB_PASSWORD` and `COUCHDB_AUTH_DB` and run from the workspace root:

```sh
bun packages/better-auth-couchmouse/maintenance.ts prepare
bun packages/better-auth-couchmouse/maintenance.ts repair
bun packages/better-auth-couchmouse/maintenance.ts repair --apply-offline
```

## Tests

Run `bun run --filter @soljourners/better-auth-couchmouse test` for unit tests.
For live tests set `COUCH_MOUSE_TEST_URL`, `COUCH_MOUSE_TEST_USER` and
`COUCH_MOUSE_TEST_PASSWORD`, then use `test:integration` instead. The suite
creates and deletes isolated databases on that server.
With the same environment, run `bun run --filter '*' test:reliability` for
both packages, and `bun run --filter @soljourners/better-auth-couchmouse test:official`
for Better Auth's adapter suites. The upstream rollback test skips when
transactions are disabled.
