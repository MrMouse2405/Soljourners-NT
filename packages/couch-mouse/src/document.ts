// Define a document class, pick its database and describe its views with
// filter, map and reduce. All of this works before we connect to CouchDB.

import { compileFilter, compileMap } from './view-compiler.ts';

export type Reducer = '_count' | '_sum' | '_stats';
export interface Stats {
	sum: number;
	count: number;
	min: number;
	max: number;
	sumsqr: number;
}

type Key = string | number | boolean | readonly Key[];
type Selection = Key | { key: Key; value: unknown };
type Selected<Doc, Result> = Result extends { key: infer K; value: infer V }
	? MappedView<K, V>
	: MappedView<Result, Doc>;

// These objects live on the class. No database connection is needed to define them.
export class Definition<K, V, R extends Reducer | undefined = undefined> {
	declare readonly row: { key: K; value: V };

	constructor(
		readonly source: string,
		readonly reducer: R
	) {}
}

class MappedView<K, V> extends Definition<K, V> {
	reduce<R extends (V extends number ? Reducer : '_count')>(reducer: R) {
		return new Definition<K, R extends '_stats' ? Stats : number, R>(this.source, reducer);
	}
}

class Filters<Doc> {
	constructor(private readonly filters: string[] = []) {}

	filter(predicate: (doc: Doc) => boolean): Filters<Doc> {
		return new Filters([...this.filters, compileFilter(predicate.toString())]);
	}

	map<const Result extends Selection>(select: (doc: Doc) => Result): Selected<Doc, Result> {
		const source = compileMap(select.toString(), this.filters);
		return new MappedView(source, undefined) as Selected<Doc, Result>;
	}
}

// The constructor tells TypeScript which fields are on `doc`. We never instantiate it.
export class Document {
	static filter<Doc>(this: new () => Doc, predicate: (doc: Doc) => boolean) {
		return new Filters<Doc>().filter(predicate);
	}

	static map<Doc, const Result extends Selection>(
		this: new () => Doc,
		select: (doc: Doc) => Result
	) {
		return new Filters<Doc>().map(select);
	}
}

export const models = new WeakMap<typeof Document, { databaseName: string; design: string }>();

export function database(name: string, designName?: string) {
	return (model: typeof Document) => {
		models.set(model, { databaseName: name, design: designName ?? model.name });
	};
}
