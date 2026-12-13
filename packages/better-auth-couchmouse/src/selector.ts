// Translate Better Auth's where clauses into CouchDB Mango filters.
// Even an OR search needs to stay inside the requested model.

import type { CleanedWhere } from 'better-auth/adapters';
import type { Selector } from 'couch-mouse';

function condition({ field, value, operator, mode }: CleanedWhere): Selector {
	const key = `data.${field}`;
	const insensitive = mode === 'insensitive';
	// Mango uses PCRE. User input is a literal search string, never a pattern.
	const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const regex = (pattern: string) => ({ [key]: { $regex: (insensitive ? '(?i)' : '') + pattern } });

	switch (operator) {
		case 'contains':
		case 'starts_with':
		case 'ends_with': {
			if (typeof value !== 'string') throw new TypeError('Expected a string search value');
			const text = escape(value);
			if (operator === 'starts_with') return regex(`^${text}`);
			if (operator === 'ends_with') return regex(`${text}\\z`);
			return regex(text);
		}
		case 'in':
		case 'not_in':
			if (!Array.isArray(value)) throw new TypeError('Expected a list of values');
			if (insensitive && value.length && value.every((item) => typeof item === 'string')) {
				const match = regex(`^(?:${value.map(escape).join('|')})\\z`);
				return operator === 'in' ? match : { $not: match };
			}
			return { [key]: { [operator === 'in' ? '$in' : '$nin']: value } };
		case 'eq':
		case 'ne':
			if (insensitive && typeof value === 'string') {
				const match = regex(`^${escape(value)}\\z`);
				return operator === 'eq' ? match : { $not: match };
			}
			if (value === null && operator === 'eq') {
				return { $or: [{ [key]: null }, { [key]: { $exists: false } }] };
			}
	}
	return { [key]: { [`$${operator}`]: value } };
}

export function selector(model: string, where: CleanedWhere[] = []): Selector {
	// Keep the model outside the OR tree so a query never crosses model boundaries.
	let result: Selector | undefined;
	for (const clause of where) {
		const next = condition(clause);
		const join = clause.connector === 'OR' ? '$or' : '$and';
		result = result ? { [join]: [result, next] } : next;
	}
	return result ? { $and: [{ model }, result] } : { model };
}
