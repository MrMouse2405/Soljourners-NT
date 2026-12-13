// Check the filters we build before sending them to CouchDB. Search text
// should stay literal, and an OR clause shouldn't pull in other models.

import { expect, test } from 'bun:test';
import type { CleanedWhere } from 'better-auth/adapters';
import { selector } from '../src/selector.ts';

const clause: CleanedWhere = {
	field: 'name',
	operator: 'contains',
	value: 'a.*(b)',
	mode: 'insensitive',
	connector: 'AND'
};

test('string searches escape regex input and isolate OR conditions to the model', () => {
	expect(
		selector('user', [clause, { ...clause, connector: 'OR', operator: 'eq', value: 'foo' }])
	).toEqual({
		$and: [
			{ model: 'user' },
			{
				$or: [
					{ 'data.name': { $regex: '(?i)a\\.\\*\\(b\\)' } },
					{ 'data.name': { $regex: '(?i)^foo\\z' } }
				]
			}
		]
	});
});

test('invalid membership filters fail before making a database request', () => {
	expect(() => selector('user', [{ ...clause, operator: 'not_in' }])).toThrow(TypeError);
});
