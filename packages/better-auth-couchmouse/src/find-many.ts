// Fetch the page and fields Better Auth asked for. Let CouchDB sort when
// it can, and sort here when an index would miss records or isn't available.

import { getLogger } from '@logtape/logtape';
import type { CustomAdapter } from 'better-auth/adapters';
import { CouchMouseHttpError, type Mango } from 'couch-mouse';
import type { Data, RecordDoc } from './store.ts';

type FindOptions = Parameters<CustomAdapter['findMany']>[0];

function compare(left: unknown, right: unknown) {
	if (typeof left === 'number' && typeof right === 'number') return left - right;
	if (typeof left === 'string' && typeof right === 'string') return left.localeCompare(right);
	return JSON.stringify(left ?? null).localeCompare(JSON.stringify(right ?? null));
}

function pickFields(data: Data, fields?: string[]) {
	if (!fields?.length) return data;
	return Object.fromEntries(fields.map((key) => [key, data[key]]));
}

export async function findMany<T>(
	query: Mango<RecordDoc>,
	{ offset = 0, limit, sortBy, select }: FindOptions,
	fieldName: (field: string) => string,
	required: boolean
) {
	const fields = select?.map(fieldName);
	if (!sortBy) {
		const page = await query.offset(offset).limit(limit).all();
		return page.map((row) => pickFields(row.data, fields) as T);
	}

	const field = fieldName(sortBy.field);
	// An index omits rows missing its field. Only use it for required fields.
	if (required) {
		try {
			const indexed = query
				.orderBy('model', sortBy.direction)
				.orderBy(`data.${field}`, sortBy.direction);
			const page = await indexed.offset(offset).limit(limit).all();
			return page.map((row) => pickFields(row.data, fields) as T);
		} catch (error) {
			if (!(error instanceof CouchMouseHttpError && error.code === 'no_usable_index')) throw error;
		}
	}
	// Optional and unindexed fields: bound memory to the requested window plus a page.
	getLogger(['better-auth-couchmouse', 'query']).debug('Sorting matching records in memory', {
		required
	});
	const direction = sortBy.direction === 'asc' ? 1 : -1;
	const rows: RecordDoc[] = [];
	for await (const page of query.pages()) {
		rows.push(...page);
		rows.sort((a, b) => direction * compare(a.data[field], b.data[field]));
		rows.splice(offset + limit);
	}
	return rows.slice(offset).map((row) => pickFields(row.data, fields) as T);
}
