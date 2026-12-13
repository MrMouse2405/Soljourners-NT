// Read and write individual documents. A save needs the right revision,
// while an update can fetch a newer copy and try the change again.

import { getLogger } from '@logtape/logtape';
import type { CouchMouse } from './client.ts';
import { CouchMouseHttpError, json } from './request.ts';
import { Mango, type Selector } from './mango.ts';

export type Stored<T> = T & { _id: string; _rev: string };
type Change<T> = (current: Stored<T>) => Partial<T> | Promise<Partial<T>>;

// Only retry a revision race. A network error might mean the write already landed.
export async function retryConflict<T>(operation: () => Promise<T>, retries = 3): Promise<T> {
	if (!Number.isSafeInteger(retries) || retries < 0) throw new RangeError('Invalid retry count');
	for (let attempt = 0; ; attempt++) {
		try {
			return await operation();
		} catch (error) {
			if (!(error instanceof CouchMouseHttpError && error.status === 409) || attempt >= retries) {
				throw error;
			}
			// Spread out contending writers rather than immediately racing again.
			getLogger(['couch-mouse', 'documents']).debug(
				'Revision conflict, retry {retry} of {retries}',
				{
					retry: attempt + 1,
					retries
				}
			);
			await Bun.sleep(Math.random() * Math.min(100, 4 * 2 ** attempt));
		}
	}
}

export class Documents<T extends object> {
	constructor(
		protected readonly client: CouchMouse,
		protected readonly path: string
	) {}

	private documentPath(id: string) {
		if (!id || id === '.' || id === '..' || id.startsWith('_')) {
			throw new TypeError('Expected a non-reserved CouchDB document ID');
		}
		return `${this.path}/${encodeURIComponent(id)}`;
	}

	async get(id: string) {
		return this.client.request<Stored<T>>(this.documentPath(id));
	}

	async insert(data: T, id: string = crypto.randomUUID()) {
		if ('_rev' in data || '_deleted' in data || '_id' in data) {
			throw new TypeError('Pass the ID separately and omit revision metadata');
		}
		return this.write(id, data);
	}

	private async write(id: string, data: T, rev?: string): Promise<Stored<T>> {
		const doc = { ...data, _id: id, _rev: rev };
		const result = await this.client.request<{ rev: string }>(
			this.documentPath(id),
			json('PUT', doc)
		);
		return { ...doc, _rev: result.rev };
	}

	// Saving a snapshot is strict: never overwrite someone else's newer revision.
	async save(doc: Stored<T>) {
		if (!doc._rev || '_deleted' in doc) {
			throw new TypeError('Expected a live document with a revision');
		}
		return this.write(doc._id, doc, doc._rev);
	}

	// The callback can run again, so keep side effects outside it.
	update(id: string, change: Partial<T> | Change<T>, retries = 3) {
		return retryConflict(async () => {
			const current = await this.get(id);
			const rev = current._rev;
			const patch = typeof change === 'function' ? await change(current) : change;
			return this.save({ ...current, ...patch, _id: id, _rev: rev });
		}, retries);
	}

	async delete(id: string, rev: string) {
		if (!rev) throw new TypeError('Deleting a document requires its revision');
		return this.client.request<{ ok: boolean; id: string; rev: string }>(
			`${this.documentPath(id)}?rev=${encodeURIComponent(rev)}`,
			{ method: 'DELETE' }
		);
	}

	find(selector: Selector = {}) {
		return new Mango<T>(this.client, this.path, { selector });
	}

	createIndex(fields: string[]) {
		return this.client.request<{ result: string; name: string; id: string }>(
			`${this.path}/_index`,
			json('POST', { index: { fields }, type: 'json' })
		);
	}
}
