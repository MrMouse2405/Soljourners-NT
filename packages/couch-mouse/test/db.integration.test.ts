// Create a temporary database on a real server and check what happens
// when we try to create it a second time.

import { expect, test } from 'bun:test';
import { CouchMouse } from '../src/index.ts';
import { options } from './integration-options.ts';

test('creates a database and reports when it already exists', async () => {
	const client = await CouchMouse.connect(options);
	const name = `couch_mouse_test_${crypto.randomUUID()}`;
	try {
		const result = await client.createDatabase(name);
		try {
			expect(result).toEqual({ ok: true });
			await expect(client.request(name)).resolves.toMatchObject({ db_name: name });
			await expect(client.createDatabase(name)).rejects.toMatchObject({
				name: 'CouchMouseHttpError',
				status: 412
			});
		} finally {
			await client.request(name, { method: 'DELETE' });
		}
	} finally {
		client.close();
	}
});
