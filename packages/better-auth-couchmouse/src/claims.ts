// CouchDB won't enforce a unique email for us. We reserve each unique value
// with its own document so two signups can't both grab it.

import { getLogger } from '@logtape/logtape';
import { SHA256 } from 'bun';
import type { getAuthTables } from 'better-auth/db';
import { CouchMouseHttpError, type Database, type Stored } from 'couch-mouse';
import type { Data } from './store.ts';

export type Claim = { owner: string };
const log = getLogger(['better-auth-couchmouse', 'claims']);

// Writes and repairs must agree on the stored names, including renamed fields.
export function uniqueFields(schema: ReturnType<typeof getAuthTables>) {
	const fields = new Map<string, string[]>();
	for (const table of Object.values(schema)) {
		const unique = Object.entries(table.fields)
			.filter(([, attr]) => attr.unique)
			.map(([field, attr]) => attr.fieldName ?? field);
		fields.set(table.modelName, unique);
	}
	return (model: string) => {
		const names = fields.get(model);
		if (!names) throw new Error('Unknown auth record. Check the supplied Better Auth schema.');
		return names;
	};
}

// Two signups for the same email must compete for the same document ID.
// Hash the key so emails and tokens don't show up in request URLs.
export function claimKeys(model: string, fields: string[], data?: Data | null) {
	const keys = new Set<string>();
	for (const field of fields) {
		const value = data?.[field];
		if (value == null) continue;
		const fingerprint = JSON.stringify([model, field, value]);
		keys.add(`unique:${SHA256.hash(fingerprint, 'hex')}`);
	}
	return keys;
}

interface ClaimChange {
	model: string;
	fields: string[];
	owner: string;
	previous?: Data;
	next: Data | null;
}

export async function withClaims(
	claims: Database<Claim>,
	change: ClaimChange,
	write: () => Promise<unknown>
) {
	const { model, fields, owner, previous, next } = change;
	const before = claimKeys(model, fields, previous);
	const after = claimKeys(model, fields, next);
	const acquired: Stored<Claim>[] = [];

	async function undo() {
		for (const claim of acquired) await claims.delete(claim._id, claim._rev);
	}

	// Reserve new values before touching the row.
	try {
		for (const key of after.difference(before)) {
			acquired.push(await claims.insert({ owner }, key));
		}
	} catch (error) {
		await undo();
		if (error instanceof CouchMouseHttpError && error.status === 409) {
			log.debug('Duplicate unique claim rejected');
			throw new Error(`Duplicate unique field for ${model}`, { cause: error });
		}
		log.warn('Unique claim reservation failed; check for stale claims');
		throw error;
	}

	try {
		await write();
	} catch (error) {
		// A conflict means nothing was written. A timeout doesn't tell us that.
		if (error instanceof CouchMouseHttpError && error.status === 409) await undo();
		else if (acquired.length)
			log.warn('Write outcome unknown after reserving unique claims', { count: acquired.length });
		throw error;
	}

	try {
		for (const key of before.difference(after)) {
			const claim = await claims.get(key);
			if (claim.owner === owner) await claims.delete(key, claim._rev);
		}
	} catch (cause) {
		// The row is committed. A cleanup conflict must never replay the write.
		log.error('Record committed but old unique claim cleanup failed');
		throw new Error('Record committed but old unique claim cleanup failed', { cause });
	}
}
