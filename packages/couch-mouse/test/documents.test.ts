// Check when a write gets another try and when we must stop, especially
// if we can't tell whether CouchDB already saved the change.

import { expect, test } from 'bun:test';
import { CouchMouseHttpError, retryConflict } from '../src/index.ts';

test('a persistent revision conflict rejects after the configured number of retries', async () => {
	let calls = 0;
	const operation = () => {
		calls++;
		return Promise.reject(new CouchMouseHttpError(409));
	};
	await expect(retryConflict(operation, 2)).rejects.toMatchObject({ status: 409 });
	expect(calls).toBe(3);
});

test('never replays a write on an unknown outcome or permission failure', async () => {
	for (const failure of [new Error('timeout'), new CouchMouseHttpError(403)]) {
		let calls = 0;
		await expect(
			retryConflict(() => {
				calls++;
				return Promise.reject(failure);
			})
		).rejects.toBe(failure);
		expect(calls).toBe(1);
	}
});
