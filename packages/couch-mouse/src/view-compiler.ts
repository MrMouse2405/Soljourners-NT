// Turn the app's filter and map callbacks into a single JavaScript function
// that CouchDB can run when it builds a view index.

import { parse, type Expression } from 'acorn';
import { compileExpression } from './view-expression.ts';

// CouchDB can't import our app. Only translate expressions we know how to
// reproduce on the server, and never run the callback to guess what it does.
function parseCallback(source: string) {
	const program = parse(`(${source})`, { ecmaVersion: 'latest' });
	const [statement] = program.body;
	if (program.body.length !== 1 || statement.type !== 'ExpressionStatement') {
		throw new TypeError('Expected one map function');
	}
	const fn = statement.expression;
	if (
		(fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression') ||
		fn.async ||
		fn.generator ||
		fn.params.length !== 1 ||
		fn.params[0].type !== 'Identifier'
	) {
		throw new TypeError('Use a synchronous map with one document parameter');
	}
	const parameter = fn.params[0].name;
	let body = fn.body;
	if (body.type === 'BlockStatement') {
		const [result] = body.body;
		if (body.body.length !== 1 || result.type !== 'ReturnStatement' || !result.argument) {
			throw new TypeError('Use a single return statement in a view callback');
		}
		body = result.argument;
	}
	return { body, parameter };
}

export function compileFilter(source: string) {
	const { body, parameter } = parseCallback(source);
	return compileExpression(body, parameter);
}

export function compileMap(source: string, filters: readonly string[] = []): string {
	const { body, parameter } = parseCallback(source);
	const expression = (node: Expression) => compileExpression(node, parameter);
	function emit(node: Expression): string {
		if (node.type === 'ConditionalExpression') {
			return `if (${expression(node.test)}) { ${emit(node.consequent)} } else { ${emit(node.alternate)} }`;
		}
		if (node.type === 'Literal' && node.value === null) return 'return;';
		// A key alone is shorthand for indexing the whole document.
		if (node.type !== 'ObjectExpression') return `emit(${expression(node)}, doc);`;
		const fields = new Map<string, string>();
		for (const field of node.properties) {
			if (field.type !== 'Property' || field.computed || field.key.type !== 'Identifier') {
				throw new TypeError('Use named key and value fields');
			}
			fields.set(field.key.name, expression(field.value));
		}
		if (node.properties.length !== 2 || !fields.has('key') || !fields.has('value')) {
			throw new TypeError('Return exactly { key, value }');
		}
		return `emit(${fields.get('key')}, ${fields.get('value')});`;
	}

	const guards = filters.map((filter) => `if (!(${filter})) return; `).join('');
	return `function (doc) { ${guards}${emit(body)} }`;
}
