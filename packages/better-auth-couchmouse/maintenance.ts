// Run this from the terminal to set up the auth database or check its unique
// claims. Repairs are a dry run unless you explicitly ask to apply them.

import { CouchMouse } from 'couch-mouse';
import { prepareAuthDatabase, repairUniqueClaims } from './src/index.ts';

const { COUCHDB_URL, COUCHDB_USER, COUCHDB_PASSWORD, COUCHDB_AUTH_DB } = Bun.env;
if (!COUCHDB_URL || !COUCHDB_USER || !COUCHDB_PASSWORD || !COUCHDB_AUTH_DB) {
	throw new Error('Set COUCHDB_URL, COUCHDB_USER, COUCHDB_PASSWORD and COUCHDB_AUTH_DB');
}
using client = await CouchMouse.connect({
	url: COUCHDB_URL,
	username: COUCHDB_USER,
	password: COUCHDB_PASSWORD
});
const [command, flag] = Bun.argv.slice(2);
if (command === 'prepare') await prepareAuthDatabase(client, COUCHDB_AUTH_DB);
else if (command === 'repair') {
	console.log(
		await repairUniqueClaims(client, COUCHDB_AUTH_DB, { apply: flag === '--apply-offline' })
	);
} else throw new Error('Use prepare or repair [--apply-offline]');
