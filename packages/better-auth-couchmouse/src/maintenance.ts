// Set up indexes from the app's auth schema, or check which unique claims
// belong to the saved records. Only apply repairs while writers are stopped.

import { getLogger } from '@logtape/logtape';
import type { BetterAuthOptions } from 'better-auth';
import { getAuthTables } from 'better-auth/db';
import type { CouchMouse, Stored } from 'couch-mouse';
import { claimKeys, uniqueFields, type Claim } from './claims.ts';
import type { RecordDoc } from './store.ts';

const log = getLogger(['better-auth-couchmouse', 'maintenance']);

// Run once during deployment, not with the application account on every boot.
export async function prepareAuthDatabase(
	client: CouchMouse,
	name: string,
	options: BetterAuthOptions = {}
) {
	log.info('Preparing auth database');
	try {
		const indexCount = await prepare(client, name, options);
		log.info('Auth database ready with {indexCount} configured indexes', { indexCount });
	} catch (error) {
		log.error('Auth database preparation failed');
		throw error;
	}
}

async function prepare(client: CouchMouse, name: string, options: BetterAuthOptions) {
	const db = await client.ensureDatabase(name);
	const fields = new Set(['id']);
	for (const table of Object.values(getAuthTables(options))) {
		for (const [field, attr] of Object.entries(table.fields)) {
			if (
				attr.unique ||
				attr.references ||
				attr.sortable ||
				attr.index ||
				field === 'identifier' ||
				field === 'expiresAt'
			) {
				fields.add(attr.fieldName ?? field);
			}
		}
	}
	await db.createIndex(['model']);
	for (const field of fields) await db.createIndex(['model', `data.${field}`]);
	return fields.size + 1;
}

// _all_docs uses byte ordering, unlike Mango's string comparisons.
async function* scan<T>(client: CouchMouse, name: string, prefix: 'row' | 'unique') {
	let start = `${prefix}:`;
	while (true) {
		const query = new URLSearchParams({
			startkey: JSON.stringify(start),
			endkey: JSON.stringify(`${prefix};`),
			inclusive_end: 'false',
			include_docs: 'true',
			limit: '501'
		});
		const { rows } = await client.request<{ rows: { doc: Stored<T> }[] }>(
			`${encodeURIComponent(name)}/_all_docs?${query}`
		);
		for (const row of rows.slice(0, 500)) yield row.doc;
		if (rows.length <= 500) return;
		start = rows[500].doc._id;
	}
}

// Offline only. A live registration can legitimately own a claim before its row exists.
export async function repairUniqueClaims(
	client: CouchMouse,
	name: string,
	{ apply = false, options = {} }: { apply?: boolean; options?: BetterAuthOptions } = {}
) {
	log.info('Checking unique claims (apply: {apply})', { apply });
	try {
		const result = await reconcile(client, name, apply, options);
		log.info('Claim check complete: {missing} missing, {stale} stale (applied: {applied})', result);
		return result;
	} catch (error) {
		log.error('Unique claim check failed (apply: {apply})', { apply });
		throw error;
	}
}

async function reconcile(
	client: CouchMouse,
	name: string,
	apply: boolean,
	options: BetterAuthOptions
) {
	const claims = client.database<Claim>(name);
	const fields = uniqueFields(getAuthTables(options));

	const expected = new Map<string, string>();
	for await (const row of scan<RecordDoc>(client, name, 'row')) {
		if (!row.data) throw new Error('Missing auth record data; repair stopped');
		for (const key of claimKeys(row.model, fields(row.model), row.data)) {
			if (expected.has(key))
				throw new Error(`Multiple records own ${key}; resolve duplicates before repair`);
			expected.set(key, row._id);
		}
	}

	const stale = [];
	for await (const claim of scan<Claim>(client, name, 'unique')) {
		if (!/^unique:[a-f0-9]{64}$/.test(claim._id) || !claim.owner?.startsWith('row:')) {
			throw new Error('Unexpected claim format; repair stopped');
		}
		const owner = expected.get(claim._id);
		if (!owner) stale.push(claim);
		else if (owner !== claim.owner) throw new Error(`Conflicting owner for ${claim._id}`);
		else expected.delete(claim._id);
	}
	if (apply) {
		for (const [key, owner] of expected) await claims.insert({ owner }, key);
		for (const claim of stale) await claims.delete(claim._id, claim._rev);
	}
	return { missing: expected.size, stale: stale.length, applied: apply };
}
