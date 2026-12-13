// This is where Better Auth meets Couch Mouse. We turn Better Auth's database
// calls into reads and writes, waiting for any startup repair to finish first.

import { getLogger } from '@logtape/logtape';
import {
	createAdapterFactory,
	type AdapterFactoryCustomizeAdapterCreator,
	type CustomAdapter
} from 'better-auth/adapters';
import type { CouchMouse } from 'couch-mouse';
import { findMany } from './find-many.ts';
import { uniqueFields } from './claims.ts';
import { store, type Data } from './store.ts';
import { serialIds } from './sequence.ts';
import { repairUniqueClaims } from './maintenance.ts';
export { prepareAuthDatabase, repairUniqueClaims } from './maintenance.ts';

type Context = Parameters<AdapterFactoryCustomizeAdapterCreator>[0];
const log = getLogger('better-auth-couchmouse');
type Methods = Required<Omit<CustomAdapter, 'options'>>;
type Input<Method extends keyof Methods> = Parameters<Methods[Method]>[0];

export function couchMouseAdapter(
	client: CouchMouse,
	database: string,
	{ repairOnStartup = false }: { repairOnStartup?: boolean } = {}
) {
	// Better Auth builds the adapter synchronously. Share one repair across
	// all calls, and keep blocking access if repair fails.
	let startup: ReturnType<typeof repairUniqueClaims> | undefined;
	const factory = createAdapterFactory({
		config: {
			adapterId: 'couch-mouse',
			adapterName: 'Couch Mouse',
			transaction: false,
			supportsNumericIds: true,
			supportsDates: false,
			supportsJSON: true,
			supportsArrays: true,
			supportsBooleans: true
		},
		adapter: (context) => {
			log.debug('Initializing Couch Mouse adapter', { repairOnStartup });
			if (repairOnStartup && !startup) {
				startup = repairUniqueClaims(client, database, { apply: true, options: context.options });
				// A failure can arrive before the first call to ready() or a database method.
				void startup.then(
					() => log.info('Couch Mouse adapter ready after startup repair'),
					() => log.error('Startup repair failed; adapter access blocked')
				);
			}
			if (!repairOnStartup) log.info('Couch Mouse adapter ready');
			return createMethods(client, database, context, startup);
		}
	});
	return Object.assign(factory, {
		async ready() {
			if (repairOnStartup && !startup)
				throw new Error('Initialize Better Auth before awaiting repair');
			return startup;
		}
	});
}

function createMethods(
	client: CouchMouse,
	database: string,
	context: Context,
	startup?: Promise<unknown>
): CustomAdapter {
	const { schema, getFieldName, options } = context;
	const nextId =
		options.advanced?.database?.generateId === 'serial' ? serialIds(client, database) : null;

	const db = store(client, database, uniqueFields(schema));

	return {
		async create({ model, data }) {
			await startup;
			const row = nextId ? { ...data, id: await nextId(model, data.id) } : data;
			await db.insert(model, row);
			return row;
		},
		async findOne<T>(filter: Input<'findOne'>) {
			await startup;
			const row = await db.find(filter).first();
			return row ? (row.data as T) : null;
		},
		async findMany<T>(filter: Input<'findMany'>) {
			await startup;
			const model = filter.modelKey ?? filter.model;
			const sort = filter.sortBy?.field;
			const required = sort === 'id' || (sort && schema[model]?.fields[sort]?.required === true);
			return findMany<T>(
				db.find(filter),
				filter,
				(field) => getFieldName({ model, field }),
				!!required
			);
		},
		async count(filter) {
			await startup;
			return db.find(filter).count();
		},
		async update<T>(filter: Input<'update'>) {
			await startup;
			const patch = filter.update as Data;
			const updated = await db.change(filter, (data) => ({ ...data, ...patch }));
			return updated as T | null;
		},
		async updateMany(filter) {
			await startup;
			return db.changeMany(filter, (data) => ({ ...data, ...filter.update }));
		},
		async delete(filter) {
			await startup;
			await db.change(filter, () => null);
		},
		async deleteMany(filter) {
			await startup;
			return db.changeMany(filter, () => null);
		},
		async consumeOne<T>(filter: Input<'consumeOne'>) {
			await startup;
			const deleted = await db.change(filter, () => null);
			return deleted as T | null;
		},
		async incrementOne<T>(filter: Input<'incrementOne'>) {
			await startup;
			const updated = await db.change(filter, (data) => {
				const next = { ...data, ...filter.set };
				for (const [key, delta] of Object.entries(filter.increment)) {
					next[key] = Number(data[key] ?? 0) + delta;
				}
				return next;
			});
			return updated as T | null;
		}
	};
}
