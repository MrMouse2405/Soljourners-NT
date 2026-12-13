// Both packages use these settings to reach the same test server.
// Fail early if we're missing a connection detail.

function requiredEnv(name: string): string {
	const value = Bun.env[name];
	if (!value) throw new Error(`Set ${name} to run the CouchDB integration suite`);
	return value;
}

export const options = {
	url: requiredEnv('COUCH_MOUSE_TEST_URL'),
	username: requiredEnv('COUCH_MOUSE_TEST_USER'),
	password: requiredEnv('COUCH_MOUSE_TEST_PASSWORD')
};
