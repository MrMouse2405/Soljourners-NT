// Exercise real CouchDB revision conflicts and run Mango searches across
// multiple pages to check filtering, ordering and bookmarks.

import { expect, test } from 'bun:test';
import { CouchMouse, database, Document } from '../src/index.ts';
import { options } from './integration-options.ts';

test('strict snapshots reject stale revisions; concurrent updates retry with fresh state', async () => {
	const client = await CouchMouse.connect(options);
	const name = `mouse_docs_${crypto.randomUUID()}`;
	@database(name)
	class Counter extends Document {
		total!: number;
	}
	const db = client.use(Counter);
	try {
		await client.createDatabase(name);
		try {
			const original = await db.insert({ total: 0 }, 'team/item ?#');
			expect(await db.get(original._id)).toEqual(original);
			await expect(db.insert({ total: 99 }, original._id)).rejects.toMatchObject({ status: 409 });
			const saved = await db.save({ ...original, total: 1 });
			expect(saved._rev).not.toBe(original._rev);
			await expect(db.save(original)).rejects.toMatchObject({ status: 409 });
			await expect(db.delete(original._id, original._rev)).rejects.toMatchObject({ status: 409 });
			await expect(
				db.update(original._id, () => {
					throw new Error('cancel change');
				})
			).rejects.toThrow('cancel change');
			expect(await db.get(original._id)).toEqual(saved);

			// Force both updates to start with the same revision.
			const barrier = Promise.withResolvers<void>();
			let calls = 0;
			const increment = () =>
				db.update(original._id, async (current) => {
					if (++calls === 2) barrier.resolve();
					await barrier.promise;
					return { total: current.total + 1 };
				});
			await Promise.all([increment(), increment()]);
			expect(calls).toBe(3);
			const latest = await db.get(original._id);
			expect(latest.total).toBe(3);
			await db.delete(latest._id, latest._rev);
			await expect(db.get(latest._id)).rejects.toMatchObject({ status: 404 });
			await expect(db.insert({ total: 0 }, '_design')).rejects.toThrow(TypeError);
			const auto = await db.insert({ total: 2 });
			expect(auto._id).toBeTruthy();
			const patched = await db.update(auto._id, { total: 7 });
			expect(patched.total).toBe(7);
			await db.delete(patched._id, patched._rev);
		} finally {
			await client.deleteDatabase(name);
		}
		await expect(client.request(name)).rejects.toMatchObject({ status: 404 });
	} finally {
		client.close();
	}
});

test('Mango ranges, nested filters, ordering, offsets and bookmarks span multiple pages', async () => {
	const client = await CouchMouse.connect(options);
	const name = `mouse_find_${crypto.randomUUID()}`;
	const db = client.database<{ index: number; info: { tag: string } }>(name);
	try {
		await client.createDatabase(name);
		try {
			const docs = Array.from({ length: 123 }, (_, index) => ({
				index,
				info: { tag: index % 2 ? 'odd' : 'even' }
			}));
			await client.request(`${name}/_bulk_docs`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ docs })
			});
			await db.createIndex(['index']);
			const sorted = db.find().where('index', '>=', 0).orderBy('index', 'desc');
			expect(await sorted.count()).toBe(123);
			expect(await sorted.limit(0).all()).toEqual([]);
			expect(await sorted.offset(2).limit(102).count()).toBe(102);
			expect((await sorted.all()).map((doc) => doc.index)).toEqual(
				docs.map((doc) => doc.index).reverse()
			);
			const range = sorted.where('index', '<', 10);
			expect((await range.offset(1).limit(2).all()).map((doc) => doc.index)).toEqual([8, 7]);
			expect((await range.first())?.index).toBe(9);
			expect(await db.find().where('index', '=', 999).first()).toBeUndefined();
			expect((await db.find({ 'info.tag': 'odd' }).all()).length).toBe(61);
			expect((await db.find().where('index', 'in', [1, 3, 5]).all()).length).toBe(3);
			const first = await sorted.limit(3).page();
			expect((await sorted.limit(3).page(first.bookmark)).docs[0].index).toBe(119);
		} finally {
			await client.deleteDatabase(name);
		}
	} finally {
		client.close();
	}
});
