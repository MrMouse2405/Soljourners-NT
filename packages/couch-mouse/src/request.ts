// Send requests to CouchDB and turn failed responses into useful errors.
// We can retry a read, but a lost reply might mean a write already landed.

import { getLogger } from '@logtape/logtape';

const log = getLogger(['couch-mouse', 'request']);

export class CouchMouseHttpError extends Error {
	constructor(
		readonly status: number,
		readonly code?: string,
		readonly reason?: string
	) {
		super(`CouchDB request failed with HTTP ${status}`);
		this.name = 'CouchMouseHttpError';
	}

	get retryable() {
		return [408, 429, 500, 502, 503, 504].includes(this.status);
	}

	static async from(response: Response) {
		const body = (await response.json().catch(() => null)) as {
			error?: unknown;
			reason?: unknown;
		} | null;
		return new CouchMouseHttpError(
			response.status,
			typeof body?.error === 'string' ? body.error : undefined,
			typeof body?.reason === 'string' ? body.reason : undefined
		);
	}
}

export function serverUrl(input: string | URL) {
	const url = new URL(input);
	if (
		!['http:', 'https:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	) {
		throw new TypeError(
			'CouchDB URL must be an HTTP(S) URL without credentials, query, or fragment'
		);
	}
	if (!url.pathname.endsWith('/')) url.pathname += '/';
	return url;
}

export function json(method: 'POST' | 'PUT', data: unknown): RequestInit {
	return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}

export type Fetch = (url: URL, init: RequestInit) => Promise<Response>;

export interface RequestEvent {
	method: string;
	status: number | null;
	durationMs: number;
	attempt: number;
	operation: 'login' | 'read' | 'write';
}

export interface Server {
	base: URL;
	fetch: Fetch;
	timeout: number;
	readRetries: number;
	onRequest?: (event: RequestEvent) => void;
}

function transient(error: unknown) {
	if (error instanceof CouchMouseHttpError) return error.retryable;
	if (!(error instanceof Error)) return false;
	if (error.name === 'TimeoutError') return true;
	return (
		'code' in error &&
		[
			'ECONNRESET',
			'ECONNREFUSED',
			'ETIMEDOUT',
			'EAI_AGAIN',
			'EPIPE',
			'ConnectionRefused',
			'ConnectionClosed',
			'SocketClosed',
			'ConnectionReset',
			'Timeout'
		].includes(String(error.code))
	);
}

// Cancel one caller's wait without cancelling a login shared by other callers.
export async function waitFor<T>(pending: Promise<T>, signal?: AbortSignal | null) {
	if (!signal) return pending;
	const stopped = Promise.withResolvers<never>();
	const abort = () => stopped.reject(signal.reason);
	signal.addEventListener('abort', abort, { once: true });
	if (signal.aborted) abort();
	try {
		return await Promise.race([pending, stopped.promise]);
	} finally {
		signal.removeEventListener('abort', abort);
	}
}

export async function send(
	server: Server,
	path: string,
	init: RequestInit,
	lifetime: AbortSignal,
	cookie?: Bun.Cookie
) {
	const { base, fetch, timeout } = server;
	const url = new URL(path, base);
	// A relative path must never take our cookie outside the CouchDB proxy.
	if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
		throw new TypeError('Request must stay within the configured CouchDB URL');
	}

	const headers = new Headers(init.headers);
	headers.set('Accept', 'application/json');
	if (cookie) {
		headers.delete('Authorization');
		headers.set('Cookie', `${cookie.name}=${cookie.value}`);
	}
	const method = (init.method ?? 'GET').toUpperCase();
	// Mango uses POST even though it only reads. Never replay an ambiguous write.
	const read =
		method === 'GET' ||
		(method === 'POST' &&
			/^[^/]+\/_find$/.test(url.pathname.slice(base.pathname.length)) &&
			typeof init.body === 'string');
	const operation = !cookie ? 'login' : read ? 'read' : 'write';
	const cancelled = init.signal ? AbortSignal.any([lifetime, init.signal]) : lifetime;
	for (let attempt = 1; ; attempt++) {
		cancelled.throwIfAborted();
		const signal = AbortSignal.any([cancelled, AbortSignal.timeout(timeout)]);
		const start = performance.now();
		let status = null;
		let outcome = 'failed';
		try {
			const response = await fetch(url, {
				...init,
				headers,
				signal,
				credentials: 'omit',
				redirect: 'error'
			});
			status = response.status;
			if (!response.ok) throw await CouchMouseHttpError.from(response);
			const data: unknown = await response.json();
			signal.throwIfAborted();
			outcome = 'completed';
			return { data, headers: response.headers };
		} catch (error) {
			cancelled.throwIfAborted();
			if (!read || attempt > server.readRetries || !transient(error)) throw error;
			outcome = 'retrying';
		} finally {
			// Never expose credentials, document IDs, selectors or payloads to telemetry.
			const durationMs = performance.now() - start;
			if (cancelled.aborted) outcome = 'cancelled';
			const event = { operation, status, attempt, durationMs, outcome };
			if (outcome === 'retrying') log.warn('Retrying CouchDB read after attempt {attempt}', event);
			else if (outcome === 'failed' && (status === null || status >= 500 || status < 400))
				log.error('CouchDB {operation} failed', event);
			else log.debug('CouchDB {operation} {outcome} (HTTP {status})', event);
			try {
				server.onRequest?.({
					method,
					operation,
					status,
					attempt,
					durationMs
				});
			} catch {
				// Instrumentation must not change the result of a committed write.
			}
		}
		await waitFor(Bun.sleep(50 * 2 ** (attempt - 1) + Math.random() * 25), cancelled);
	}
}
