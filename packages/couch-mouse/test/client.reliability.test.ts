// Simulate dropped connections, slow responses and expired sessions.
// Check that reads recover, renewals are shared and writes aren't repeated.

import { expect, test } from 'bun:test';
import { CouchMouse, type RequestEvent } from '../src/index.ts';

const options = { url: 'http://localhost:5984', username: 'alice', password: 'secret' };
const login = (token: number) =>
	Response.json({ name: 'alice' }, { headers: { 'Set-Cookie': `AuthSession=${token}; HttpOnly` } });

test('a dropped socket during a read recovers after the endpoint restarts', async () => {
	const hostname = '127.0.0.1';
	const started = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<Response>();
	const server = Bun.serve({
		hostname,
		port: 0,
		fetch(request) {
			if (new URL(request.url).pathname === '/_session') return login(1);
			started.resolve();
			return reply.promise;
		}
	});
	const port = server.port;
	try {
		using client = await CouchMouse.connect({ ...options, url: server.url });
		const pending = client.request('db/doc');
		await started.promise;
		const stopped = server.stop(true);
		reply.resolve(new Response(null, { status: 503 }));
		await stopped;
		const restarted = Bun.serve({ hostname, port, fetch: () => Response.json({ ok: true }) });
		try {
			await expect(pending).resolves.toEqual({ ok: true });
		} finally {
			await restarted.stop(true);
		}
	} finally {
		await server.stop(true);
	}
});

test('a stalled Mango read exhausts its timeout budget', async () => {
	let reads = 0;
	using client = await CouchMouse.connect({
		...options,
		timeoutMs: 20,
		readRetries: 1,
		fetch: (url, init) => {
			if (url.pathname === '/_session') return Promise.resolve(login(1));
			reads++;
			return new Promise<Response>((_, reject) =>
				init.signal!.addEventListener('abort', () => reject(init.signal!.reason as Error), {
					once: true
				})
			);
		}
	});
	await expect(client.database('db').find().first()).rejects.toMatchObject({
		name: 'TimeoutError'
	});
	expect(reads).toBe(2);
});

test('100 concurrent 401s share one renewal and stale replies reuse the new session', async () => {
	let logins = 0;
	using client = await CouchMouse.connect({
		...options,
		fetch: async (url, init) => {
			if (url.pathname === '/_session') {
				await Bun.sleep(5);
				return login(++logins);
			}
			if (new Headers(init.headers).get('Cookie') === 'AuthSession=1') {
				return new Response(null, { status: 401 });
			}
			return Response.json({ ok: true });
		}
	});
	const results = await Promise.all(Array.from({ length: 100 }, () => client.request('db/doc')));
	expect(logins).toBe(2);
	expect(results.every((result) => Bun.deepEquals(result, { ok: true }))).toBe(true);
});

test('an idle client refreshes before sending a write, with no write replay', async () => {
	let logins = 0;
	let writes = 0;
	using client = await CouchMouse.connect({
		...options,
		refreshAfterMs: 1,
		fetch: (url, init) => {
			if (url.pathname === '/_session') return Promise.resolve(login(++logins));
			expect(new Headers(init.headers).get('Cookie')).toBe('AuthSession=2');
			writes++;
			return Promise.reject(Object.assign(new Error('lost reply'), { code: 'ECONNRESET' }));
		}
	});
	await Bun.sleep(5);
	await expect(client.database('db').insert({ x: 1 })).rejects.toThrow('lost reply');
	expect(writes).toBe(1);
});

test('malformed server responses, permission errors and rejected renewals stay bounded', async () => {
	let logins = 0;
	let calls = 0;
	using client = await CouchMouse.connect({
		...options,
		fetch: (url) => {
			if (url.pathname === '/_session') return Promise.resolve(login(++logins));
			calls++;
			if (url.pathname === '/bad')
				return Promise.resolve(new Response('proxy error', { status: 400 }));
			return Promise.resolve(
				Response.json({ error: 'unauthorized', reason: 'expired' }, { status: 401 })
			);
		}
	});
	await expect(client.request('bad')).rejects.toMatchObject({ status: 400, retryable: false });
	await expect(client.request('private')).rejects.toMatchObject({
		status: 401,
		code: 'unauthorized',
		reason: 'expired',
		retryable: false
	});
	expect(logins).toBe(2);
	expect(calls).toBe(3);
});

test('a temporary outage recovers for reads and telemetry excludes credentials and document paths', async () => {
	const events: RequestEvent[] = [];
	let available = false;
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		fetch(request) {
			if (new URL(request.url).pathname === '/_session') return login(1);
			return available ? Response.json({ ok: true }) : new Response(null, { status: 503 });
		}
	});
	try {
		using client = await CouchMouse.connect({
			...options,
			url: server.url,
			onRequest: (event) => {
				events.push(event);
				if (event.status === 503) available = true;
			}
		});
		expect(await client.request('private/user-id')).toEqual({ ok: true });
		expect(events.map((event) => event.status)).toEqual([200, 503, 200]);
		expect(JSON.stringify(events)).not.toMatch(/secret|alice|private|user-id|AuthSession/);
	} finally {
		await server.stop(true);
	}
});

test('close cancels shared renewal and cannot resurrect a session', async () => {
	const started = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<Response>();
	let logins = 0;
	const client = await CouchMouse.connect({
		...options,
		fetch: (url) => {
			if (url.pathname !== '/_session') return Promise.resolve(new Response(null, { status: 401 }));
			if (++logins === 1) return Promise.resolve(login(1));
			started.resolve();
			return reply.promise;
		}
	});
	const pending = client.request('db');
	await started.promise;
	client.close();
	reply.resolve(login(2));
	await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
	await expect(client.request('db')).rejects.toMatchObject({ name: 'AbortError' });
});
