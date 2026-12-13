// Better Auth's own tests use Vitest. Point it at just that suite so Bun
// can keep running the rest of our tests.

import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: { include: ['test/official.vitest.ts'], silent: true, pool: 'threads' }
});
