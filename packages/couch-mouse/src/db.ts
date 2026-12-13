// A handle for one database. It brings document operations, design updates
// and view queries together so callers only have to name the database once.

import type { CouchMouse } from './client.ts';
import { Documents } from './documents.ts';
import { syncDesign, type Design } from './design.ts';
import { viewPath, type View, type ViewOptions, type ViewRow } from './views.ts';

export function databasePath(name: string) {
	if (!name || name === '.' || name === '..') {
		throw new TypeError('Provide a CouchDB database name');
	}

	// A slash can be part of a database name. Send the whole name as one path segment.
	return encodeURIComponent(name);
}

// Opening a handle is local. Only the methods below talk to CouchDB.
export class Database<T extends object = Record<string, unknown>> extends Documents<T> {
	constructor(client: CouchMouse, name: string) {
		super(client, databasePath(name));
	}

	syncDesign(design: Design) {
		return syncDesign(this.client, this.path, design);
	}

	async queryView<Key, Value>(
		view: View<Key, Value>,
		options: ViewOptions<NoInfer<Key>> = {}
	): Promise<ViewRow<Key, Value>[]> {
		const path = `${this.path}/${viewPath(view, options)}`;
		const result = await this.client.request<{ rows: ViewRow<Key, Value>[] }>(path);
		return result.rows;
	}
}
