// Check the JavaScript we generate for views without running CouchDB.
// Equivalent maps should match, and unsupported callbacks should fail early.

import { expect, test } from 'bun:test';
import { defineDesign, Document } from '../src/index.ts';

test('reusing a filter keeps each view independent', () => {
	class Post extends Document {
		published!: boolean;
		featured!: boolean;
		date!: string;
		static visible = this.filter((doc) => doc.published);
		static promoted = this.visible.filter((doc) => doc.featured).map((doc) => doc.date);
		static recent = this.visible.map((doc) => doc.date);
	}
	expect(Post.promoted.source).toContain('doc.featured');
	expect(Post.recent.source).not.toContain('doc.featured');
	expect(Post.recent.source).toContain('doc.published');
});

interface Article {
	date: string;
	title: string;
}

test('equivalent maps generate the same index definition', () => {
	const design = defineDesign<Article>()('Blog', (view) => ({
		first: view.map((article) => ({ key: article.date, value: article })),
		second: view.map((doc) => {
			return { key: doc.date, value: doc };
		})
	}));
	expect(design.views.first.map).toBe(design.views.second.map);
});

test('rejects closures and calls before any design is sent to CouchDB', () => {
	const prefix = crypto.randomUUID();
	expect(() =>
		defineDesign<Article>()('Blog', (view) => ({
			bad: view.map((doc) => ({ key: prefix, value: doc }))
		}))
	).toThrow('outside the document');
	expect(() =>
		defineDesign<Article>()('Blog', (view) => ({
			bad: view.map((doc) => ({ key: doc.title.toLowerCase(), value: doc }))
		}))
	).toThrow('CallExpression');
});
