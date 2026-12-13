// When an app asks for serial IDs, each model gets its own counter.
// Deleting a record doesn't put its number back in circulation.

import { CouchMouseHttpError, retryConflict, type CouchMouse } from 'couch-mouse';

export function serialIds(client: CouchMouse, database: string) {
	const counters = client.database<{ last: number }>(database);
	return (model: string, requested?: unknown) => {
		const key = `sequence:${model}`;
		const explicit =
			typeof requested === 'number' && Number.isSafeInteger(requested) && requested > 0
				? requested
				: undefined;
		return retryConflict(async () => {
			const counter = await counters.get(key).catch((error) => {
				if (error instanceof CouchMouseHttpError && error.status === 404) return null;
				throw error;
			});
			if (counter && explicit && explicit <= counter.last) return explicit;
			const last = explicit ?? (counter?.last ?? 0) + 1;
			if (!Number.isSafeInteger(last)) throw new RangeError('Serial ID exhausted');
			if (counter) await counters.save({ ...counter, last });
			else await counters.insert({ last }, key);
			return last;
		}, 20);
	};
}
