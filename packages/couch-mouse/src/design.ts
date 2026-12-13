// Keep CouchDB's saved views in sync with the app's definitions.
// If they already match, skip the write so CouchDB can keep its indexes.

import { getLogger } from '@logtape/logtape';
import type { CouchMouse } from './client.ts';
import { CouchMouseHttpError, json } from './request.ts';
import type { View } from './views.ts';

export interface Design {
	name: string;
	views: Record<string, View>;
}

interface StoredDesign {
	_rev: string;
	language?: string;
	views?: Record<string, { map: string; reduce?: string }>;
}

export async function syncDesign(client: CouchMouse, database: string, design: Design) {
	const path = `${database}/_design/${encodeURIComponent(design.name)}`;
	const views = Object.fromEntries(
		Object.entries(design.views).map(([name, view]) => [
			name,
			{ map: view.map, reduce: view.reduce }
		])
	);

	let current: StoredDesign | undefined;
	try {
		current = await client.request<StoredDesign>(path);
	} catch (error) {
		if (!(error instanceof CouchMouseHttpError && error.status === 404)) throw error;
	}

	// Each design owns its view list. Avoid a write (and an index rebuild) if nothing changed.
	const language = current?.language ?? 'javascript';
	if (current && language === 'javascript' && Bun.deepEquals(current.views ?? {}, views)) return;

	// Carry _rev forward so CouchDB catches concurrent edits instead of losing them.
	await client.request(path, json('PUT', { ...current, language: 'javascript', views }));
	getLogger(['couch-mouse', 'design']).info('Synchronized {viewCount} CouchDB views', {
		viewCount: Object.keys(views).length
	});
}
