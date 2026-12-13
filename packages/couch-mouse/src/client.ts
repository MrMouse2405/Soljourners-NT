/**
 * ()-()
 *  \"/  Couch Mouse
 *   `
 *
 * This is the app's connection to CouchDB. We handle login, session renewal
 * and shutdown so all the databases and models can share one client.
 */

import { Cookie, FetchSession } from 'bun';
import { getLogger } from '@logtape/logtape';
import { Database, databasePath } from './db.ts';
import type { Document } from './document.ts';
import { bindModel } from './model.ts';
import {
	CouchMouseHttpError,
	json,
	send,
	serverUrl,
	waitFor,
	type Fetch,
	type Server,
	type RequestEvent
} from './request.ts';

const log = getLogger(['couch-mouse', 'client']);

export interface CouchMouseOptions {
	url: string | URL;
	username: string;
	password: string;
	timeoutMs?: number;
	fetch?: Fetch;
	readRetries?: number;
	refreshAfterMs?: number;
	onRequest?: (event: RequestEvent) => void;
}

export class CouchMouse {
	readonly #pool = new FetchSession();
	readonly #server: Server;
	readonly #credentials: { name: string; password: string };
	#lifetime = new AbortController();
	#sessionCookie: Cookie | undefined;
	readonly #refreshAfter: number;
	#refreshAt = 0;
	#refreshing?: Promise<Cookie>;

	private constructor(options: CouchMouseOptions) {
		const timeout = options.timeoutMs ?? 5000;
		if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) {
			throw new RangeError('CouchDB timeout must be a positive integer up to 2147483647 ms');
		}
		if (!options.username || !options.password) {
			throw new TypeError('Provide a non-empty CouchDB username and password');
		}
		const readRetries = options.readRetries ?? 2;
		if (!Number.isInteger(readRetries) || readRetries < 0 || readRetries > 6) {
			throw new RangeError('readRetries must be an integer from 0 to 6');
		}
		this.#refreshAfter = options.refreshAfterMs ?? 480_000;
		if (!Number.isSafeInteger(this.#refreshAfter) || this.#refreshAfter <= 0) {
			throw new RangeError('refreshAfterMs must be a positive integer');
		}
		this.#server = {
			base: serverUrl(options.url),
			fetch: options.fetch ?? this.#pool.fetch,
			readRetries,
			onRequest: options.onRequest,
			timeout
		};
		this.#credentials = { name: options.username, password: options.password };
	}

	static async connect(options: CouchMouseOptions): Promise<CouchMouse> {
		const client = new CouchMouse(options);
		await client.reconnect();
		return client;
	}

	async reconnect(): Promise<void> {
		// Start fresh: older requests and login attempts belong to the old session.
		log.debug(this.#sessionCookie ? 'Reconnecting to CouchDB' : 'Connecting to CouchDB');
		this.close();
		const lifetime = new AbortController();
		this.#lifetime = lifetime;
		try {
			await this.#login(lifetime.signal);
			log.info('Connected to CouchDB');
		} catch (error) {
			if (!lifetime.signal.aborted) log.error('CouchDB connection failed');
			lifetime.abort(error);
			if (this.#lifetime === lifetime) this.#pool.close();
			throw error;
		}
	}

	async #login(signal: AbortSignal) {
		const response = await send(this.#server, '_session', json('POST', this.#credentials), signal);
		const session = response.data as { name: string } | null;
		// Another reconnect or close may have won the race.
		signal.throwIfAborted();
		if (session?.name !== this.#credentials.name) {
			throw new Error('CouchDB did not authenticate the configured user');
		}
		const cookie = response.headers
			.getSetCookie()
			.map((header) => Cookie.parse(header))
			.find((cookie) => cookie.name === 'AuthSession' && cookie.value);
		if (!cookie) throw new Error('CouchDB did not return an AuthSession cookie');
		if (cookie.secure && this.#server.base.protocol !== 'https:') {
			throw new Error('CouchDB requires HTTPS for its AuthSession cookie');
		}
		this.#sessionCookie = cookie;
		this.#refreshAt = performance.now() + this.#refreshAfter;
		return cookie;
	}

	// Renewal shares a login without aborting other requests on this client.
	async #renew(stale: Cookie, signal: AbortSignal) {
		signal.throwIfAborted();
		if (this.#sessionCookie && this.#sessionCookie !== stale) return this.#sessionCookie;
		this.#refreshing ??= this.#refresh(signal);
		return this.#refreshing;
	}

	async #refresh(signal: AbortSignal) {
		log.debug('Renewing CouchDB session');
		try {
			const cookie = await this.#login(signal);
			log.info('CouchDB session renewed');
			return cookie;
		} catch (error) {
			if (!signal.aborted) log.error('CouchDB session renewal failed');
			throw error;
		} finally {
			if (!signal.aborted) this.#refreshing = undefined;
		}
	}

	close(): void {
		// Keep the username and password so callers can log in again later.
		const connected = !!this.#sessionCookie;
		this.#sessionCookie = undefined;
		this.#refreshing = undefined;
		this.#lifetime.abort(new DOMException('CouchDB client is closed', 'AbortError'));
		this.#pool.close();
		if (connected) log.info('CouchDB connection closed');
	}

	[Symbol.dispose]() {
		this.close();
	}

	async createDatabase(name: string) {
		const result = await this.request<{ ok: boolean }>(databasePath(name), { method: 'PUT' });
		log.info('Created CouchDB database');
		return result;
	}

	async ensureDatabase<T extends object = Record<string, unknown>>(name: string) {
		try {
			await this.createDatabase(name);
		} catch (error) {
			// Another process may have created it first.
			if (!(error instanceof CouchMouseHttpError && error.status === 412)) throw error;
		}
		return this.database<T>(name);
	}

	async deleteDatabase(name: string) {
		const result = await this.request<{ ok: boolean }>(databasePath(name), { method: 'DELETE' });
		log.info('Deleted CouchDB database');
		return result;
	}

	database<T extends object = Record<string, unknown>>(name: string) {
		return new Database<T>(this, name);
	}

	use<Model extends typeof Document>(model: Model) {
		return bindModel(this, model);
	}

	async request<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
		const lifetime = this.#lifetime.signal;
		lifetime.throwIfAborted();
		if (!this.#sessionCookie) throw new Error('CouchDB client is reconnecting');
		init.signal?.throwIfAborted();
		let cookie = this.#sessionCookie;
		if (this.#refreshing || performance.now() >= this.#refreshAt || cookie.isExpired()) {
			cookie = await waitFor(this.#renew(cookie, lifetime), init.signal);
		}
		try {
			return (await send(this.#server, path, init, lifetime, cookie)).data as T;
		} catch (error) {
			// A rejected login did not write anything. Never replay a consumed stream.
			if (!(error instanceof CouchMouseHttpError && error.status === 401)) throw error;
			if (init.body != null && typeof init.body !== 'string') throw error;
			cookie = await waitFor(this.#renew(cookie, lifetime), init.signal);
			return (await send(this.#server, path, init, lifetime, cookie)).data as T;
		}
	}
}
