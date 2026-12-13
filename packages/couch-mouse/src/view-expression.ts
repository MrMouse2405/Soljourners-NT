// Walk each piece of a view expression and write it out for CouchDB.
// Reject anything we can't translate, like a reference to a local variable.

import type { Expression, PrivateIdentifier, SpreadElement, Super } from 'acorn';

type Node = Expression | SpreadElement | Super | PrivateIdentifier;
const operators = ['===', '!==', '<', '>', '<=', '>=', '&&', '||'];

// Rebuild only the expressions CouchDB can evaluate without our app.
export function compileExpression(node: Node, parameter: string): string {
	const compile = (child: Node) => compileExpression(child, parameter);
	switch (node.type) {
		case 'Identifier':
			// Renaming the parameter shouldn't rebuild the index.
			if (node.name === parameter) return 'doc';
			throw new TypeError(`View cannot reference "${node.name}" outside the document`);
		case 'Literal':
			if ('regex' in node || 'bigint' in node) break;
			return JSON.stringify(node.value);
		case 'MemberExpression':
			if (node.computed || node.property.type !== 'Identifier') break;
			return `${compile(node.object)}.${node.property.name}`;
		case 'ArrayExpression': {
			const items = node.elements.map((item) => {
				if (!item) throw new TypeError('View arrays cannot have holes');
				return compile(item);
			});
			return `[${items.join(', ')}]`;
		}
		case 'ObjectExpression': {
			const fields = node.properties.map((field) => {
				if (field.type !== 'Property' || field.computed || field.key.type !== 'Identifier') {
					throw new TypeError('Use plain named fields in a view object');
				}
				return `${JSON.stringify(field.key.name)}: ${compile(field.value)}`;
			});
			return `{${fields.join(', ')}}`;
		}
		case 'LogicalExpression':
		case 'BinaryExpression':
			if (!operators.includes(node.operator)) break;
			return `(${compile(node.left)} ${node.operator} ${compile(node.right)})`;
		case 'UnaryExpression':
			if (node.operator === '!') return `!${compile(node.argument)}`;
	}
	throw new TypeError(`Unsupported view expression: ${node.type}`);
}
