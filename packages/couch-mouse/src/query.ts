// Build a query for a class view, then read the results as full rows,
// just the values, or grouped totals.

import type { Database } from './db.ts';
import type { View, ViewOptions, ViewRow } from './views.ts';
import type { Reducer } from './document.ts';

// CouchDB returns a single null key for totals, or one row per key when grouped.
type Row<K, V, R, Grouped> = R extends Reducer
	? { key: Grouped extends true ? K : null; value: V }
	: ViewRow<K, V>;

export class Query<K, V, R extends Reducer | undefined, Grouped extends boolean = false> {
	constructor(
		private readonly db: Pick<Database, 'queryView'>,
		private readonly view: View<K, V>,
		private readonly options: ViewOptions<K> = {}
	) {}

	// Return a fresh query so a limit on one request can't affect another.
	private with(options: ViewOptions<K>) {
		return new Query<K, V, R, Grouped>(this.db, this.view, { ...this.options, ...options });
	}

	key(key: K) {
		return this.with({ key });
	}

	descending() {
		return this.with({ descending: true });
	}

	limit(limit: number) {
		if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid view limit');
		return this.with({ limit });
	}

	group(this: R extends Reducer ? Query<K, V, R, Grouped> : never) {
		return new Query<K, V, R, true>(this.db, this.view, { ...this.options, group: true });
	}

	async rows(): Promise<Row<K, V, R, Grouped>[]> {
		const rows = await this.db.queryView(this.view, this.options);
		return rows as Row<K, V, R, Grouped>[];
	}

	async all(): Promise<Expanded<K, V, Grouped>[]> {
		const rows = await this.rows();
		// A grouped total isn't useful without the key it belongs to.
		return (this.options.group ? rows : rows.map((row) => row.value)) as Expanded<K, V, Grouped>[];
	}

	async first(): Promise<Expanded<K, V, Grouped> | undefined> {
		const [value] = await this.limit(1).all();
		return value;
	}
}

type Expanded<K, V, Grouped> = Grouped extends true ? { key: K; value: V } : V;
