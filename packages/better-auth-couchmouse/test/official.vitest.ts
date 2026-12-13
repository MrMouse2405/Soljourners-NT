// Give Better Auth's official adapter suites a temporary CouchDB database
// and clean it up once Vitest finishes.

import { afterAll } from 'vitest';
import {
	testAdapter,
	normalTestSuite,
	caseInsensitiveTestSuite,
	joinsTestSuite,
	numberIdTestSuite,
	transactionsTestSuite,
	uuidTestSuite,
	authFlowTestSuite
} from '@better-auth/test-utils/adapter';
import { CouchMouse } from 'couch-mouse';
import { options } from '../../couch-mouse/test/integration-options.ts';
import { couchMouseAdapter, prepareAuthDatabase } from '../src/index.ts';

const client = await CouchMouse.connect(options);
const name = `mouse_official_${crypto.randomUUID()}`;
await client.createDatabase(name);
afterAll(async () => {
	try {
		await client.deleteDatabase(name);
	} finally {
		client.close();
	}
});

const suite = await testAdapter({
	adapter: () => couchMouseAdapter(client, name),
	runMigrations: (options) => prepareAuthDatabase(client, name, options),
	tests: [
		normalTestSuite(),
		caseInsensitiveTestSuite(),
		uuidTestSuite(),
		authFlowTestSuite(),
		joinsTestSuite(),
		numberIdTestSuite(),
		transactionsTestSuite()
	]
});
suite.execute();
