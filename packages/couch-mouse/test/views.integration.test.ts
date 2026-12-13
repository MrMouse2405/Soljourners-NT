// Send our view definitions to CouchDB and query the indexes it builds.
// Check the results and make sure syncing an unchanged design skips the write.

import { expect, test } from 'bun:test';
import { CouchMouse, database, defineDesign, Document } from '../src/index.ts';
import { options } from './integration-options.ts';

interface Article {
	title: string;
	date: string;
	published: boolean;
}

const design = defineDesign<Article>()('Blog', (view) => ({
	byDate: view.map((doc) => ({ key: doc.date, value: doc })),
	published: view.map((doc) => (doc.published ? { key: doc.title, value: doc.date } : null))
}));

test('class views filter, project, group and reduce independently', async () => {
	const name = `couch_mouse_test_${crypto.randomUUID()}`;
	@database(name)
	class Post extends Document {
		author!: string;
		title!: string;
		published!: boolean;
		views!: number;

		static popular = this.filter((doc) => doc.published)
			.filter((doc) => doc.views > 10)
			.map((doc) => ({ key: doc.views, value: doc.title }));
		static byAuthor = this.map((doc) => doc.author);
		static counts = this.map((doc) => doc.author).reduce('_count');
		static totals = this.map((doc) => ({ key: doc.author, value: doc.views })).reduce('_sum');
		static stats = this.map((doc) => ({ key: doc.author, value: doc.views })).reduce('_stats');
	}

	const client = await CouchMouse.connect(options);
	const blog = client.use(Post);
	try {
		await blog.sync();
		try {
			const read = () => client.request<{ _rev: string }>(`${name}/_design/Post`);
			const first = await read();
			await blog.sync();
			expect((await read())._rev).toBe(first._rev);

			const docs: Post[] = [
				{ author: 'a', title: 'One', published: true, views: 20 },
				{ author: 'a', title: 'Two', published: false, views: 50 },
				{ author: 'b', title: 'Three', published: true, views: 5 },
				{ author: 'b', title: 'Four', published: true, views: 30 }
			];
			await client.request(`${name}/_bulk_docs`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ docs })
			});
			expect(await blog.views.popular.descending().limit(1).all()).toEqual(['Four']);
			expect(await blog.views.popular.all()).toEqual(['One', 'Four']);
			expect((await blog.views.byAuthor.key('a').all()).map((post) => post.author)).toEqual([
				'a',
				'a'
			]);
			expect(await blog.views.counts.group().all()).toEqual([
				{ key: 'a', value: 2 },
				{ key: 'b', value: 2 }
			]);
			expect(await blog.views.totals.first()).toBe(105);
			expect((await blog.views.stats.first())?.max).toBe(50);
		} finally {
			await client.request(name, { method: 'DELETE' });
		}
	} finally {
		client.close();
	}
});

test('syncs one design, queries its indexes and updates only changed definitions', async () => {
	const client = await CouchMouse.connect(options);
	const name = `couch_mouse_test_${crypto.randomUUID()}`;
	const blog = client.database(name);
	const readDesign = () => client.request<{ _rev: string }>(`${name}/_design/Blog`);
	try {
		await client.createDatabase(name);
		try {
			await blog.syncDesign(design);
			const first = await readDesign();
			await blog.syncDesign(design);
			expect((await readDesign())._rev).toBe(first._rev);

			const docs: Article[] = [
				{ title: 'Old', date: '2026-01-01', published: true },
				{ title: 'New', date: '2026-03-01', published: false },
				{ title: 'Middle', date: '2026-02-01', published: true }
			];
			await client.request(`${name}/_bulk_docs`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ docs })
			});
			const rows = await blog.queryView(design.views.byDate, { descending: true, limit: 2 });
			expect(rows.map((row) => row.value.title)).toEqual(['New', 'Middle']);
			const published = await blog.queryView(design.views.published, { startkey: 'A' });
			expect(published.map((row) => row.key)).toEqual(['Middle', 'Old']);

			const updated = defineDesign<Article>()('Blog', (view) => ({
				byDate: view.map((doc) => ({ key: doc.date, value: doc.title }))
			}));
			await blog.syncDesign(updated);
			expect((await readDesign())._rev).not.toBe(first._rev);
			const matches = await blog.queryView(updated.views.byDate, { key: '2026-01-01' });
			expect(matches[0].value).toBe('Old');
		} finally {
			await client.request(name, { method: 'DELETE' });
		}
	} finally {
		client.close();
	}
});
