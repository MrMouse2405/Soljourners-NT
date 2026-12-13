// Build a Mango search one step at a time. CouchDB sends results in pages,
// so we follow its bookmarks when the caller wants more than one page.

import type { CouchMouse } from './client.ts';
import type { Stored } from './documents.ts';
import { json } from './request.ts';

export type Selector = Record<string, unknown>;
const pageSize = 100;
const operators = {
	'=': '$eq',
	'!=': '$ne',
	'<': '$lt',
	'<=': '$lte',
	'>': '$gt',
	'>=': '$gte',
	in: '$in',
	not_in: '$nin'
};
type Operator = keyof typeof operators;
interface Options {
	selector: Selector;
	sort?: Record<string, 'asc' | 'desc'>[];
	limit?: number;
	skip?: number;
}
interface Page<T> {
	docs: Stored<T>[];
	bookmark: string;
	warning?: string;
}

export class Mango<T extends object> {
	constructor(
		private readonly client: CouchMouse,
		private readonly path: string,
		private readonly options: Options
	) {}

	private with(options: Partial<Options>) {
		return new Mango<T>(this.client, this.path, { ...this.options, ...options });
	}

	where<K extends keyof Stored<T> & string, O extends Operator>(
		field: K,
		operator: O,
		value: O extends 'in' | 'not_in' ? Stored<T>[K][] : Stored<T>[K]
	) {
		const condition = { [field]: { [operators[operator]]: value } };
		const previous = this.options.selector;
		return this.with({
			selector: Object.keys(previous).length ? { $and: [previous, condition] } : condition
		});
	}

	orderBy(
		field: (keyof Stored<T> & string) | `${keyof T & string}.${string}`,
		direction: 'asc' | 'desc' = 'asc'
	) {
		return this.with({ sort: [...(this.options.sort ?? []), { [field]: direction }] });
	}

	limit(limit: number) {
		if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid limit');
		return this.with({ limit });
	}

	offset(skip: number) {
		if (!Number.isSafeInteger(skip) || skip < 0) throw new RangeError('Invalid offset');
		return this.with({ skip });
	}

	page(bookmark?: string) {
		return this.fetchPage(bookmark, this.options.limit ?? pageSize);
	}

	private fetchPage(bookmark: string | undefined, limit: number) {
		const skip = bookmark ? 0 : this.options.skip;
		return this.client.request<Page<T>>(
			`${this.path}/_find`,
			json('POST', { ...this.options, bookmark, limit, skip })
		);
	}

	// CouchDB only returns one page at a time, even for an unbounded query.
	async *pages() {
		let remaining = this.options.limit ?? Infinity;
		let bookmark: string | undefined;
		while (remaining > 0) {
			const size = Math.min(pageSize, remaining);
			const page = await this.fetchPage(bookmark, size);
			yield page.docs;
			remaining -= page.docs.length;
			if (page.docs.length < size) return;
			// Don't keep fetching the same page if the server stops advancing.
			if (!page.bookmark || bookmark === page.bookmark) return;
			bookmark = page.bookmark;
		}
	}

	async count() {
		let count = 0;
		for await (const docs of this.pages()) count += docs.length;
		return count;
	}

	async all() {
		const docs: Stored<T>[] = [];
		for await (const page of this.pages()) docs.push(...page);
		return docs;
	}

	async first(): Promise<Stored<T> | undefined> {
		return (await this.limit(1).all())[0];
	}
}
