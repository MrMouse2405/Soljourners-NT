// Interrupt signups and race writes against live CouchDB to check claim
// repair and ID allocation. Also check that a sorted page takes one request.

import { expect, test } from 'bun:test';
import { betterAuth } from 'better-auth';
import { CouchMouse, type RequestEvent } from 'couch-mouse';
import { options } from '../../couch-mouse/test/integration-options.ts';
import { couchMouseAdapter, prepareAuthDatabase, repairUniqueClaims } from '../src/index.ts';

const model = 'user';
const data = { name: 'Alex', email: 'alex@example.org', emailVerified: false };

test('startup repairs once before concurrent writes and blocks access on failure', async () => {
	using client = await CouchMouse.connect(options);
	const name = `mouse_startup_${crypto.randomUUID()}`;
	await client.createDatabase(name);
	try {
		const db = client.database(name);
		const original = couchMouseAdapter(client, name)({});
		await original.create({ model, data });
		const claim = await db.find({ owner: { $exists: true } }).first();
		await db.delete(claim!._id, claim!._rev);
		await db.insert({ owner: 'row:user:gone' }, `unique:${'a'.repeat(64)}`);

		const database = couchMouseAdapter(client, name, { repairOnStartup: true });
		const auth = betterAuth({
			database,
			baseURL: 'http://localhost:3000',
			secret: crypto.randomUUID()
		});
		const { adapter } = await auth.$context;
		const attempts = await Promise.allSettled(
			Array.from({ length: 5 }, () => adapter.create({ model, data }))
		);
		expect(
			attempts.every(
				(result) =>
					result.status === 'rejected' &&
					result.reason instanceof Error &&
					/Duplicate/.test(result.reason.message)
			)
		).toBe(true);
		expect(await database.ready()).toEqual({ missing: 1, stale: 1, applied: true });
		expect(await adapter.count({ model })).toBe(1);
		expect(await repairUniqueClaims(client, name)).toEqual({
			missing: 0,
			stale: 0,
			applied: false
		});

		await db.insert({ model: 'unknown', data: {} }, 'row:unknown:1');
		const broken = couchMouseAdapter(client, name, { repairOnStartup: true });
		const blocked = broken({});
		await expect(broken.ready()).rejects.toThrow('Unknown auth record');
		await expect(blocked.count({ model })).rejects.toThrow('Unknown auth record');
		await expect(blocked.create({ model, data })).rejects.toThrow('Unknown auth record');
	} finally {
		await client.deleteDatabase(name);
	}
});

test('offline repair recovers interrupted registrations and preserves committed rows', async () => {
	using client = await CouchMouse.connect(options);
	const name = `mouse_repair_${crypto.randomUUID()}`;
	await client.createDatabase(name);
	try {
		// Lose the connection between the reservation and record, then after a real commit.
		let commit = false;
		using interrupted = await CouchMouse.connect({
			...options,
			fetch: async (url, init) => {
				if (init.method === 'PUT' && decodeURIComponent(url.pathname).includes('/row:user:')) {
					if (commit) await (await fetch(url, init)).json();
					throw new Error('connection lost');
				}
				return fetch(url, init);
			}
		});
		const failing = couchMouseAdapter(interrupted, name)({});
		const adapter = couchMouseAdapter(client, name)({});
		await expect(failing.create({ model, data })).rejects.toThrow('connection lost');
		expect(await repairUniqueClaims(client, name)).toEqual({
			missing: 0,
			stale: 1,
			applied: false
		});
		await expect(adapter.create({ model, data })).rejects.toThrow('Duplicate');
		expect((await repairUniqueClaims(client, name, { apply: true })).stale).toBe(1);

		commit = true;
		await expect(failing.create({ model, data })).rejects.toThrow('connection lost');
		expect(await adapter.count({ model })).toBe(1);
		expect(await repairUniqueClaims(client, name, { apply: true })).toEqual({
			missing: 0,
			stale: 0,
			applied: true
		});
		await expect(adapter.create({ model, data })).rejects.toThrow('Duplicate');

		const db = client.database(name);
		const claim = await db.find({ owner: { $exists: true } }).first();
		await db.delete(claim!._id, claim!._rev);
		expect((await repairUniqueClaims(client, name, { apply: true })).missing).toBe(1);
		await expect(adapter.create({ model, data })).rejects.toThrow('Duplicate');
	} finally {
		await client.deleteDatabase(name);
	}
});

test('simultaneous registrations have one winner and serial IDs stay unique', async () => {
	using client = await CouchMouse.connect(options);
	const name = `mouse_register_${crypto.randomUUID()}`;
	await client.createDatabase(name);
	try {
		const factory = couchMouseAdapter(client, name);
		const adapter = factory({});
		const outcomes = await Promise.allSettled(
			Array.from({ length: 50 }, () => adapter.create({ model, data }))
		);
		expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
		expect(await adapter.count({ model })).toBe(1);
		const serial = factory({ advanced: { database: { generateId: 'serial' } } });
		const users = await Promise.all(
			Array.from({ length: 10 }, (_, i) =>
				serial.create<Record<string, unknown>, { id: string }>({
					model,
					data: { ...data, email: `alex${i}@example.org` }
				})
			)
		);
		expect(new Set(users.map((user) => user.id)).size).toBe(10);
	} finally {
		await client.deleteDatabase(name);
	}
}, 30000);

test('indexed sort reads a page instead of scanning 2,000 users', async () => {
	const events: RequestEvent[] = [];
	using client = await CouchMouse.connect({ ...options, onRequest: (event) => events.push(event) });
	const name = `mouse_load_${crypto.randomUUID()}`;
	await client.createDatabase(name);
	try {
		await prepareAuthDatabase(client, name);
		for (let batch = 0; batch < 10; batch++) {
			const docs = Array.from({ length: 200 }, (_, index) => {
				const id = String(batch * 200 + index).padStart(4, '0');
				return {
					_id: `row:user:${id}`,
					model,
					data: { ...data, id, name: `user${id}`, email: `${id}@example.org` }
				};
			});
			const saved = await client.request<{ ok: boolean }[]>(`${name}/_bulk_docs`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ docs })
			});
			expect(saved.every((doc) => doc.ok)).toBe(true);
		}
		const adapter = couchMouseAdapter(client, name)({});
		events.length = 0;
		const page = await adapter.findMany<{ name: string }>({
			model,
			sortBy: { field: 'name', direction: 'desc' },
			limit: 10,
			offset: 5
		});
		expect(page[0].name).toBe('user1994');
		expect(events).toHaveLength(1);
		expect(events[0].status).toBe(200);
		console.log(`Indexed page (2,000 users): ${events[0].durationMs.toFixed(1)}ms`);
		// Bulk fixtures bypassed the adapter. Every page should need email claims.
		expect((await repairUniqueClaims(client, name)).missing).toBe(2000);
	} finally {
		await client.deleteDatabase(name);
	}
}, 30000);
