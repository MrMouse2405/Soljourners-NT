// Define named views without a document class and build the URLs used to
// query them. Class views use the same query options and row types.

import { compileMap } from './view-compiler.ts';
import type { Reducer } from './document.ts';

type Entry<Key, Value> = { key: Key; value: Value };

// Keep the inferred row type around for queries. Only the map source goes to CouchDB.
interface MapDefinition<Key = unknown, Value = unknown> {
	map: string;
	readonly rowType?: Entry<Key, Value>;
}

export interface View<Key = unknown, Value = unknown> extends MapDefinition<Key, Value> {
	design: string;
	name: string;
	reduce?: Reducer;
}

export interface ViewOptions<Key> {
	key?: Key;
	startkey?: Key;
	endkey?: Key;
	inclusive_end?: boolean;
	descending?: boolean;
	limit?: number;
	skip?: number;
	group?: boolean;
}

export type ViewRow<Key, Value> = Entry<Key, Value> & { id: string };

export function checkName(name: string) {
	if (!name || name === '.' || name === '..' || name.includes('/')) {
		throw new TypeError(`Invalid design or view name: ${name}`);
	}
}

export function defineDesign<Document extends object>() {
	function map<Key, Value>(
		select: (doc: Document) => Entry<Key, Value> | null
	): MapDefinition<Key, Value> {
		return { map: compileMap(select.toString()) };
	}

	return function <Maps extends Record<string, MapDefinition>>(
		design: string,
		build: (view: { map: typeof map }) => Maps
	) {
		checkName(design);
		const entries = Object.entries(build({ map })).map(([name, definition]) => {
			checkName(name);
			return [name, { ...definition, design, name }] as const;
		});
		const views = Object.fromEntries(entries) as {
			[Name in keyof Maps]: Maps[Name] & View;
		};
		return { name: design, views };
	};
}

export function viewPath(view: View, options: ViewOptions<unknown>) {
	const query = new URLSearchParams();
	for (const [name, value] of Object.entries(options)) {
		if (value !== undefined) query.set(name, JSON.stringify(value));
	}
	return `_design/${encodeURIComponent(view.design)}/_view/${encodeURIComponent(view.name)}?${query}`;
}
