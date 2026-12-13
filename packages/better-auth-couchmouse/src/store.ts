// Store each auth record as a CouchDB document. When two writes race,
// recheck the original filter before trying to change the same record again.

import type { CleanedWhere } from 'better-auth/adapters';
import { retryConflict, type CouchMouse, type Stored } from 'couch-mouse';
import { selector } from './selector.ts';
import { withClaims, type Claim } from './claims.ts';

export type Data = Record<string, unknown>;
export type RecordDoc = { model: string; data: Data };
type Row = Stored<RecordDoc>;
type Change = (data: Data) => Data | null;
type Filter = { model: string; where?: CleanedWhere[] };

export function store(
	client: CouchMouse,
	database: string,
	uniqueFields: (model: string) => string[]
) {
	const records = client.database<RecordDoc>(database);
	const claims = client.database<Claim>(database);

	function find({ model, where }: Filter) {
		return records.find(selector(model, where));
	}

	function insert(model: string, data: Data) {
		if (!data.id || (typeof data.id !== 'string' && typeof data.id !== 'number')) {
			throw new Error('Couch Mouse requires a string or numeric ID');
		}
		const owner = `row:${encodeURIComponent(model)}:${data.id}`;
		const fields = uniqueFields(model);
		return withClaims(claims, { model, fields, owner, next: data }, () =>
			records.insert({ model, data }, owner)
		);
	}

	async function change(filter: Filter, apply: Change, initial?: Row) {
		const row = initial ?? (await find(filter).first());
		if (!row) return null;
		const fields = uniqueFields(filter.model);
		const sameRow = find(filter).where('_id', '=', row._id);
		let firstAttempt = true;
		return retryConflict(async () => {
			// On a retry, the same row must still match. Never consume a different token.
			const current = firstAttempt ? row : await sameRow.first();
			firstAttempt = false;
			if (!current) return null;
			const data = apply(current.data);
			if (data && data.id !== current.data.id) throw new Error('Cannot change a record ID');
			const { model, _id: owner, _rev } = current;
			await withClaims(claims, { model, fields, owner, previous: current.data, next: data }, () =>
				data ? records.save({ ...current, data }) : records.delete(owner, _rev)
			);
			return data ?? current.data;
		});
	}

	async function changeMany(filter: Filter, apply: Change) {
		let count = 0;
		for (const row of await find(filter).all()) {
			if (await change(filter, apply, row)) count++;
		}
		return count;
	}

	return { find, insert, change, changeMany };
}
