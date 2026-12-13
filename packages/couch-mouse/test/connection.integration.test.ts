// Ask a real CouchDB server to accept a valid login, let us reconnect
// after closing the client and reject the wrong password.

import { expect, test } from 'bun:test';
import { CouchMouse } from '../src/index.ts';
import { options } from './integration-options.ts';

test('authenticates, closes, and reconnects against CouchDB', async () => {
	const client = await CouchMouse.connect(options);
	try {
		const session = await client.request('_session');
		expect(session).toMatchObject({ userCtx: { name: options.username } });
		client.close();
		await expect(client.request('_up')).rejects.toMatchObject({ name: 'AbortError' });
		await client.reconnect();
		await expect(client.request('_session')).resolves.toMatchObject({
			userCtx: { name: options.username }
		});
	} finally {
		client.close();
	}
});

test('rejects invalid credentials', async () => {
	await expect(
		CouchMouse.connect({ ...options, password: `${options.password}-wrong` })
	).rejects.toMatchObject({ name: 'CouchMouseHttpError', status: 401 });
});
