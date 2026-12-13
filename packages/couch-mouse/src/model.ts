// When you call client.use(), hook the class up to its database and turn
// its static views into queries. Calling sync() sets them up on the server.

import type { CouchMouse } from './client.ts';
import { Definition, models, type Document, type Reducer } from './document.ts';
import { CouchMouseHttpError } from './request.ts';
import { Query } from './query.ts';
import { checkName, type View } from './views.ts';

type AnyView = Definition<unknown, unknown, Reducer | undefined>;

function isView(field: unknown): field is AnyView {
	return field instanceof Definition;
}

// Only static view definitions become queries, not the class's other properties.
type QueryFor<Field> = Field extends Definition<infer K, infer V, infer R> ? Query<K, V, R> : never;
type Queries<Model> = {
	[Name in keyof Model as Model[Name] extends AnyView ? Name : never]: QueryFor<Model[Name]>;
};

export function bindModel<Model extends typeof Document>(client: CouchMouse, model: Model) {
	const metadata = models.get(model);
	if (!metadata?.databaseName) throw new TypeError('Add @database("name") to your document class');
	const { databaseName, design } = metadata;
	const db = client.database<InstanceType<Model>>(databaseName);
	checkName(design);

	const views = Object.create(null) as Record<string, View>;
	const queries = Object.create(null) as Record<string, unknown>;
	for (const [name, field] of Object.entries(model)) {
		if (!isView(field)) continue;
		checkName(name);
		const view = { design, name, map: field.source, reduce: field.reducer };
		views[name] = view;
		queries[name] = new Query(db, view);
	}

	async function sync() {
		const definition = { name: design, views };
		// Existing databases can sync without server admin rights.
		try {
			await db.syncDesign(definition);
		} catch (error) {
			if (!(error instanceof CouchMouseHttpError && error.status === 404)) throw error;
			await client.ensureDatabase(databaseName);
			await db.syncDesign(definition);
		}
	}
	return Object.assign(db, { views: queries as Queries<Model>, sync });
}
