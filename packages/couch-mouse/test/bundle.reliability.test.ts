// Build and run a tiny minified app to make sure Bun's optimizations
// don't change the design name or the map function we send to CouchDB.

import { expect, test } from 'bun:test';

test('Bun production minification preserves the design ID and generated server map', async () => {
	const result = await Bun.build({
		entrypoints: [`${import.meta.dir}/fixtures/bundle.ts`],
		target: 'bun',
		minify: true
	});
	const run = Bun.spawn([process.execPath, '-'], {
		stdin: result.outputs[0],
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const output = await new Response(run.stdout).text();
	expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
	expect(JSON.parse(output)).toEqual({
		design: 'Article',
		map: 'function (doc) { if (!(doc.published)) return; emit(doc.date, doc.title); }'
	});
});
