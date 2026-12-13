// Fake CouchDB's replies so we can inspect the session cookie and control
// exactly when a login finishes, even after the client has closed.

import { expect, test } from 'bun:test';
import { CouchMouse } from '../src/index.ts';

const options = { url: 'http://localhost:5984/couch', username: 'alice', password: 'a:b' };

test('leaving a using scope closes the client even when work throws', async () => {
	const client = await CouchMouse.connect({
		...options,
		fetch: () => Promise.resolve(loginResponse('first'))
	});
	expect(() => {
		using session = client;
		expect(session).toBe(client);
		throw new Error('stop work');
	}).toThrow('stop work');
	await expect(client.request('_up')).rejects.toMatchObject({ name: 'AbortError' });
});

function loginResponse(token: string) {
	return Response.json(
		{ name: 'alice', roles: [] },
		{ headers: { 'Set-Cookie': `AuthSession=${token}; Path=/; HttpOnly` } }
	);
}

test('logs in with credentials and sends only the session cookie on later requests', async () => {
	const fetch = (url: URL, init: RequestInit) => {
		const headers = new Headers(init.headers);
		expect(headers.get('Authorization')).toBeNull();
		expect(init.redirect).toBe('error');
		if (init.method === 'POST') {
			expect(url.href).toBe('http://localhost:5984/couch/_session');
			expect(init.body).toBe(JSON.stringify({ name: 'alice', password: 'a:b' }));
			expect(headers.get('Cookie')).toBeNull();
			return Promise.resolve(loginResponse('first'));
		}
		expect(url.href).toBe('http://localhost:5984/couch/_up');
		expect(headers.get('Cookie')).toBe('AuthSession=first');
		return Promise.resolve(Response.json({ status: 'ok' }));
	};
	const client = await CouchMouse.connect({ ...options, fetch });
	try {
		await expect(client.request('_up')).resolves.toEqual({ status: 'ok' });
		await expect(client.request('https://other.example/_session')).rejects.toThrow(TypeError);
		await expect(client.request('../_session')).rejects.toThrow(TypeError);
	} finally {
		client.close();
	}
});

test('close cancels in-flight work and blocks new requests', async () => {
	const fetch = async (url: URL, init: RequestInit) => {
		if (url.pathname.endsWith('/_session')) {
			return loginResponse('first');
		}
		return new Promise<Response>((_, reject) => {
			const signal = init.signal!;
			signal.addEventListener(
				'abort',
				() => reject(new DOMException('Request aborted', 'AbortError')),
				{ once: true }
			);
		});
	};
	const client = await CouchMouse.connect({ ...options, fetch });
	const pending = client.request('_up');
	client.close();
	client.close();
	await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
	await expect(client.request('_up')).rejects.toMatchObject({ name: 'AbortError' });
});

test('a failed reconnect blocks requests until authentication succeeds again', async () => {
	let available = true;
	let logins = 0;
	const fetch = (_url: URL, init: RequestInit) => {
		if (!available) return Promise.resolve(new Response(null, { status: 503 }));
		if (init.method === 'POST') return Promise.resolve(loginResponse(`token${++logins}`));
		expect(new Headers(init.headers).get('Cookie')).toBe('AuthSession=token2');
		return Promise.resolve(Response.json({ userCtx: { name: 'alice' } }));
	};
	const client = await CouchMouse.connect({ ...options, fetch });
	try {
		available = false;
		await expect(client.reconnect()).rejects.toMatchObject({ status: 503 });
		await expect(client.request('_session')).rejects.toMatchObject({ status: 503 });

		available = true;
		await client.reconnect();
		await expect(client.request('_session')).resolves.toMatchObject({ userCtx: { name: 'alice' } });
	} finally {
		client.close();
	}
});

test('rejects a successful login response without an AuthSession cookie', async () => {
	const fetch = () => Promise.resolve(Response.json({ name: 'alice' }));
	await expect(CouchMouse.connect({ ...options, fetch })).rejects.toThrow('AuthSession cookie');
});

test('a late login response cannot reopen a closed client', async () => {
	const lateLogin = Promise.withResolvers<Response>();
	let firstLogin = true;
	const fetch = () => {
		if (!firstLogin) return lateLogin.promise;
		firstLogin = false;
		return Promise.resolve(loginResponse('first'));
	};

	const client = await CouchMouse.connect({ ...options, fetch });
	const reconnecting = client.reconnect();
	client.close();
	lateLogin.resolve(loginResponse('late'));

	await expect(reconnecting).rejects.toMatchObject({ name: 'AbortError' });
	await expect(client.request('_up')).rejects.toMatchObject({ name: 'AbortError' });
});
