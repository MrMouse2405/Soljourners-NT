# Couch Mouse

Requires Bun 1.4.3 or newer. Each client uses its own `Bun.FetchSession`.
For scripts, `using client = await CouchMouse.connect(options)` closes the
client automatically when the scope ends. For a long-running server, keep
the client open for the lifetime of the app.

One client holds one CouchDB session. Share it across database handles, then
close it when your app shuts down. The first request after `refreshAfterMs`
(default 8 minutes) renews the session. Concurrent requests share one login.
After a 401, requests with no body or a string body get one authenticated retry.
`reconnect()` forces a fresh login and cancels outstanding work.

GET and Mango reads retry transient failures twice with backoff. Set
`readRetries` to 0–6 and `timeoutMs` per attempt (default 5000). Writes are
never retried after an ambiguous network failure. Check the stored document
before deciding whether to repeat a write.

`CouchMouseHttpError` includes `status`, `code`, `reason` and `retryable`.
Server-provided reasons can contain private data. For metrics, pass
`onRequest(event)` to `connect()`: each attempt reports method, operation,
status (null without a response), attempt number and duration in milliseconds.

## Logging

Both packages emit structured LogTape events. Install `@logtape/logtape` in
your server app and configure it once before connecting. Neither library
installs a sink or changes the application's settings.

```ts
import { configure, getConsoleSink } from '@logtape/logtape';

await configure({
	sinks: { console: getConsoleSink() },
	loggers: [
		{ category: 'couch-mouse', lowestLevel: 'info', sinks: ['console'] },
		{ category: 'better-auth-couchmouse', lowestLevel: 'info', sinks: ['console'] }
	]
});
```

`info` covers connections, renewal, shutdown, database creation/deletion and
design updates. Read retries emit warnings. For attempt timings and HTTP
statuses enable `debug` on `['couch-mouse', 'request']`. Revision retries
use `['couch-mouse', 'documents']`. Logs omit URLs, headers, bodies, raw
errors and CouchDB reason strings. `onRequest` works independently.

## Class-first API

```ts
import { CouchMouse, database, Document } from 'couch-mouse';

@database('blog')
export class Article extends Document {
	title!: string;
	date!: string;
	published!: boolean;
	authorId!: string;

	static byDate = this.map((doc) => doc.date);
	static titles = this.filter((doc) => doc.published).map((doc) => ({
		key: doc.date,
		value: doc.title
	}));
	static counts = this.map((doc) => doc.authorId).reduce('_count');
}

const client = await CouchMouse.connect({ url, username, password });
try {
	const blog = client.use(Article);
	await blog.sync(); // setup only

	const articles = await blog.views.byDate.descending().limit(20).all();
	const newestTitle = await blog.views.titles.descending().first();
	const counts = await blog.views.counts.group().all();
} finally {
	client.close();
}
```

`client.use(Article)` is local. `sync()` creates the database if missing and owns
the whole view list in `_design/Article`. The class name is the design name, so
use `@database('blog', 'Article')` to pin it across minified builds.
Removing a view removes it on the next sync.

Start with `this.map()` or chain `this.filter()` before `.map()`. Return a key
to index the whole document, or `{ key, value }` to project a smaller value.
Use `_count` to count rows, or `_sum` and `_stats` for numeric values.

Use `.key(value)` for an exact match. `.all()` returns values, `.first()` returns
one value or `undefined`, and `.rows()` keeps the keys and document IDs.
Reduced rows have no document ID. `.group().all()` keeps each key with its total.

## Documents and revision conflicts

The same methods work on `client.use(Article)` and `client.database<Article>('blog')`.
Call `client.createDatabase('blog')` to create a database explicitly (HTTP 412 if
it exists). `await client.ensureDatabase<Article>('blog')` creates it if missing
and returns a database handle either way. `client.deleteDatabase('blog')` removes
the entire database.

```ts
const article = await blog.insert({
	title: 'First draft',
	authorId: 'alex',
	date: new Date().toISOString(),
	published: false
}); // pass a second argument to supply your own document ID

const draft = await blog.get(article._id);
const saved = await blog.save({ ...draft, published: true });
const revised = await blog.update(saved._id, (current) => ({ title: current.title + '!' }));
await blog.delete(revised._id, revised._rev);
```

`save` and `delete` reject stale revisions with `CouchMouseHttpError` (409).
`update(id, patchOrCallback, retries = 3)` re-reads the document on conflicts.
Keep the callback free of external side effects: it may run more than once.
Set retries to zero for a single write attempt.

## Mango queries

```ts
await blog.createIndex(['date']); // during setup, before ordering by date
const recent = blog.find().where('date', '>=', '2026-01-01').orderBy('date', 'desc');
const latest = await recent.first();
const articles = await recent.offset(5).limit(20).all();
const count = await blog.find({ published: true }).count();
```

`find()` also accepts raw Mango selectors, including nested fields and `$or`.
`where()` adds AND conditions (`=`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `not_in`).
`first()` returns `undefined` when empty. `all()` follows bookmarks; for large
results use `for await (const batch of recent.pages())` or call `page(bookmark)`
on the same query to resume from a previous page.

## Lower-level API

```ts
import { CouchMouse, defineDesign } from 'couch-mouse';

interface Article {
	title: string;
	date: string; // use consistent UTC ISO timestamps for chronological ordering
	published: boolean;
}

export const Blog = defineDesign<Article>()('Blog', (view) => ({
	byDate: view.map((doc) => ({ key: doc.date, value: doc })),
	published: view.map((doc) => (doc.published ? { key: doc.date, value: doc.title } : null))
}));

const client = await CouchMouse.connect({ url, username, password });
try {
	const blog = client.database('blog');
	await blog.syncDesign(Blog); // setup only, after creating the database

	const rows = await blog.queryView(Blog.views.byDate, { descending: true, limit: 20 });
	for (const row of rows) console.log(row.id, row.key, row.value.title);
} finally {
	client.close();
}
```

`database('blog')` opens a local handle. Use `await client.createDatabase('blog')`
once to provision a new database. `syncDesign` owns the **whole view list** in
`_design/Blog`: removing a view from the definition removes it on the next sync.
Use a dedicated design name. Unchanged definitions skip the write. A conflicting
update surfaces as `CouchMouseHttpError` with status 409.

Maps are parsed once when you define the design. Use a single expression or a
single `return` with `{ key, value }`. A ternary can return `null` to skip a
document. Use plain field access, JSON literals, arrays, objects, comparisons
and boolean operators. Calls, imports and closures aren't available on CouchDB.
The interface provides editor hints, not runtime validation: CouchDB indexes
every ordinary document in the database, so filter on a type field if needed.

Queries return `{ id, key, value }[]`. Use `key` for exact matches or `startkey`
and `endkey` for ranges. For descending ranges, put the higher key first.

## Tests

Run `bun run --filter couch-mouse test` from the workspace root. For live tests,
set `COUCH_MOUSE_TEST_URL`, `COUCH_MOUSE_TEST_USER` and `COUCH_MOUSE_TEST_PASSWORD`
and run `bun run --filter couch-mouse test:integration`. Use a test server with
permission to create and delete temporary databases.
Run `bun run --filter couch-mouse test:reliability` with the same settings for
contention, session, outage and minified-build checks.
