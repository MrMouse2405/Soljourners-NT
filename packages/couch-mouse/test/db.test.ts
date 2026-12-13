// Inspect the database creation request without a server. Even a name
// with a slash in it should travel as one part of the URL.

import { expect, test } from 'bun:test';
import { CouchMouse } from '../src/index.ts';

test('creates a database by sending an authenticated PUT with an encoded name', async () => {
	const client = await CouchMouse.connect({
		url: 'http://localhost:5984/couch',
		username: 'alice',
		password: 'test-password',
		fetch(url, init) {
			if (url.pathname === '/couch/_session') {
				return Promise.resolve(
					Response.json({ name: 'alice' }, { headers: { 'Set-Cookie': 'AuthSession=test' } })
				);
			}
			expect(url.pathname).toBe('/couch/team%2Fnotes');
			expect(init.method).toBe('PUT');
			expect(new Headers(init.headers).get('Cookie')).toBe('AuthSession=test');
			return Promise.resolve(Response.json({ ok: true }, { status: 201 }));
		}
	});

	try {
		await expect(client.createDatabase('team/notes')).resolves.toEqual({ ok: true });
		await expect(client.createDatabase('..')).rejects.toThrow(TypeError);
	} finally {
		client.close();
	}
});
