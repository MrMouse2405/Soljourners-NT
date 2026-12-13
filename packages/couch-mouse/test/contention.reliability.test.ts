// Have 100 writers increment the same CouchDB document at once.
// The final count tells us whether any updates got lost along the way.

import { expect, test } from 'bun:test';
import { CouchMouse } from '../src/index.ts';
import { options } from './integration-options.ts';

test('100 concurrent updates retain every increment on a single document', async () => {
	using client = await CouchMouse.connect(options);
	const name = `mouse_contention_${crypto.randomUUID()}`;
	await client.createDatabase(name);
	try {
		const db = client.database<{ count: number }>(name);
		await db.insert({ count: 0 }, 'shared');
		const started = performance.now();
		const results = await Promise.allSettled(
			Array.from({ length: 100 }, () =>
				db.update('shared', (row) => ({ count: row.count + 1 }), 100)
			)
		);
		expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
		expect((await db.get('shared')).count).toBe(100);
		console.log(`100 concurrent writes: ${(performance.now() - started).toFixed(1)}ms`);
	} finally {
		await client.deleteDatabase(name);
	}
}, 30000);
