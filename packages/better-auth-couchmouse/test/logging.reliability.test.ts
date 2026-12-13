// Capture logs from both packages during a simulated outage and recovery.
// We want enough detail to follow what happened without exposing private data.

import { configure, reset, type LogRecord } from '@logtape/logtape';
import { expect, test } from 'bun:test';
import { CouchMouse } from 'couch-mouse';
import { couchMouseAdapter } from '../src/index.ts';

test('shared LogTape configuration captures lifecycle events without auth or document data', async () => {
	const records: LogRecord[] = [];
	await configure({
		sinks: {
			capture: (record) => {
				records.push(record);
			}
		},
		loggers: [
			{ category: ['logtape', 'meta'], sinks: [] },
			{ category: 'couch-mouse', lowestLevel: 'debug', sinks: ['capture'] },
			{ category: 'better-auth-couchmouse', lowestLevel: 'debug', sinks: ['capture'] }
		]
	});
	try {
		let reads = 0;
		const client = await CouchMouse.connect({
			url: 'http://localhost:5984',
			username: 'private-user',
			password: 'private-password',
			fetch: (url, init) =>
				Promise.try(() => {
					if (url.pathname === '/_session')
						return Response.json(
							{ name: 'private-user' },
							{
								headers: { 'Set-Cookie': 'AuthSession=private-cookie' }
							}
						);
					if (url.pathname.endsWith('/_all_docs')) return Response.json({ rows: [] });
					if (init.method === 'PUT')
						return Response.json({ error: 'conflict', reason: 'private-reason' }, { status: 409 });
					if (++reads === 1) return new Response(null, { status: 401 });
					if (reads === 2) return new Response(null, { status: 503 });
					return Response.json({ secret: 'private-response' });
				})
		});
		try {
			await client.request('private-db/private-document');
			const factory = couchMouseAdapter(client, 'private-db', { repairOnStartup: true });
			const adapter = factory({});
			await expect(
				adapter.create({
					model: 'user',
					data: { name: 'private-name', email: 'private@example.org' }
				})
			).rejects.toThrow('Duplicate');
		} finally {
			client.close();
		}
		expect(records.some((r) => r.level === 'warning' && r.properties.status === 503)).toBe(true);
		expect(records.some((r) => r.properties.applied === true && r.properties.stale === 0)).toBe(
			true
		);
		const output = JSON.stringify(records);
		expect(output).toContain('session renewed');
		expect(output).toContain('adapter ready');
		expect(output).toContain('connection closed');
		expect(output).not.toMatch(/private|AuthSession|unique:|row:user:/);
	} finally {
		await reset();
	}
});
