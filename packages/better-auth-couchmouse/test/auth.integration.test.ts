// Run Better Auth against a real CouchDB database. Check everyday auth flows
// and what happens when requests race for the same email or one-time token.

import { expect, test } from 'bun:test';
import { betterAuth } from 'better-auth';
import { CouchMouse } from 'couch-mouse';
import { couchMouseAdapter } from '../src/index.ts';
import { options } from '../../couch-mouse/test/integration-options.ts';

async function withDatabase(run: (adapter: ReturnType<typeof couchMouseAdapter>) => Promise<void>) {
	const client = await CouchMouse.connect(options);
	const name = `mouse_auth_${crypto.randomUUID()}`;
	try {
		await client.createDatabase(name);
		try {
			await run(couchMouseAdapter(client, name));
		} finally {
			await client.deleteDatabase(name);
		}
	} finally {
		client.close();
	}
}

test(
	'Better Auth signs up, signs in, retrieves and invalidates a session',
	() =>
		withDatabase(async (database) => {
			const auth = betterAuth({
				secret: crypto.randomUUID() + crypto.randomUUID(),
				baseURL: 'http://localhost:3000',
				database,
				emailAndPassword: { enabled: true }
			});
			const credentials = { email: 'alex@example.com', password: crypto.randomUUID() };
			const signup = await auth.api.signUpEmail({ body: { ...credentials, name: 'Alex' } });
			expect(signup.user.email).toBe(credentials.email);
			expect(signup.user.createdAt).toBeInstanceOf(Date);
			const response = await auth.api.signInEmail({ body: credentials, asResponse: true });
			expect(response.status).toBe(200);
			const cookie = response.headers
				.getSetCookie()
				.map((header) => header.split(';')[0])
				.join('; ');
			const headers = new Headers({ cookie });
			const session = await auth.api.getSession({ headers });
			expect(session?.user.id).toBe(signup.user.id);
			await auth.api.signOut({ headers });
			expect(await auth.api.getSession({ headers })).toBeNull();
		}),
	15000
);

test('filters, projections, sorting, dates, bulk operations and unique field changes', () =>
	withDatabase(async (factory) => {
		const db = factory({});
		expect(db.options?.adapterConfig.transaction).toBe(false);
		const model = 'user';
		const create = (name: string) =>
			db.create({ model, data: { name, email: `${name}@example.com`, emailVerified: false } });
		await Promise.all(['Ann', 'Bob', 'Cat'].map(create));
		expect(await db.count({ model })).toBe(3);
		const rows = await db.findMany({
			model,
			select: ['name'],
			sortBy: { field: 'name', direction: 'desc' },
			limit: 1,
			offset: 1
		});
		expect(rows).toEqual([{ name: 'Bob' }]);
		const where = [{ field: 'name', value: 'ann', mode: 'insensitive' as const }];
		expect(await db.findOne({ model, where })).toMatchObject({ name: 'Ann' });
		expect(
			await db.count({
				model,
				where: [{ field: 'email', operator: 'ends_with', value: '@example.com' }]
			})
		).toBe(3);
		expect(
			await db.count({ model, where: [{ field: 'createdAt', operator: 'gt', value: new Date(0) }] })
		).toBe(3);
		expect(
			await db.count({
				model,
				where: [{ field: 'name', operator: 'in', value: ['ann', 'CAT'], mode: 'insensitive' }]
			})
		).toBe(2);
		expect(
			await db.count({
				model,
				where: [{ field: 'name', operator: 'not_in', value: ['Ann', 'Cat'] }]
			})
		).toBe(1);
		expect(
			await db.count({ model, where: [{ field: 'name', operator: 'contains', value: '.*' }] })
		).toBe(0);
		expect(
			await db.count({
				model,
				where: [
					{ field: 'name', operator: 'starts_with', value: 'Bo' },
					{ field: 'name', value: 'Cat', connector: 'OR' }
				]
			})
		).toBe(2);
		await expect(db.update({ model, where, update: { email: 'Bob@example.com' } })).rejects.toThrow(
			'Duplicate'
		);
		await db.update({ model, where, update: { email: 'new@example.com' } });
		await create('Ann');
		expect(await db.updateMany({ model, where, update: { emailVerified: true } })).toBe(2);
		expect(await db.deleteMany({ model, where: [{ field: 'emailVerified', value: true }] })).toBe(
			2
		);
		expect(await db.count({ model })).toBe(2);
		expect(await db.findOne({ model, where })).toBeNull();
		await db.delete({ model, where: [{ field: 'name', value: 'Bob' }] });
		expect(await db.count({ model })).toBe(1);
		await create('Bob');
		expect(await db.count({ model })).toBe(2);
	}));

test('custom model/field names and a rejected duplicate ID do not leak unique reservations', () =>
	withDatabase(async (factory) => {
		const db = factory({ user: { modelName: 'members', fields: { email: 'address' } } });
		const create = (id: string, email: string) =>
			db.create({
				model: 'user',
				forceAllowId: true,
				data: { id, email, name: 'Sam', emailVerified: false }
			});
		await create('first', 'one@example.com');
		await expect(create('first', 'two@example.com')).rejects.toMatchObject({ status: 409 });
		await create('second', 'two@example.com');
		const found = await db.findOne({
			model: 'user',
			where: [{ field: 'email', value: 'two@example.com' }]
		});
		expect(found).toMatchObject({ id: 'second', email: 'two@example.com' });
	}));

test('concurrent duplicates, guarded increments and one-time consumption', () =>
	withDatabase(async (factory) => {
		const db = factory({ user: { additionalFields: { points: { type: 'number' } } } });
		const model = 'user';
		const create = () =>
			db.create({
				model,
				data: { name: 'Alex', email: 'alex@example.com', emailVerified: false, points: 0 }
			});
		const results = await Promise.allSettled([create(), create()]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		expect(await db.count({ model })).toBe(1);
		const increment = () =>
			db.incrementOne({
				model,
				where: [{ field: 'points', operator: 'lt', value: 2 }],
				increment: { points: 1 }
			});
		const updates = await Promise.all([increment(), increment(), increment()]);
		expect(updates.filter(Boolean)).toHaveLength(2);
		expect(await db.findOne({ model, where: [] })).toMatchObject({ points: 2 });
		const verification = 'verification';
		await db.create({
			model: verification,
			data: { identifier: 'test', value: 'otp', expiresAt: new Date(Date.now() + 60000) }
		});
		const consume = () =>
			db.consumeOne({ model: verification, where: [{ field: 'identifier', value: 'test' }] });
		const outcomes = await Promise.all([consume(), consume()]);
		expect(outcomes.filter(Boolean)).toHaveLength(1);
		expect(await db.count({ model: verification })).toBe(0);
	}));
