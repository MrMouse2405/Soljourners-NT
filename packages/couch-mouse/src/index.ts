// Everything apps can import from couch-mouse lives behind this entry point.

export { CouchMouse, type CouchMouseOptions } from './client.ts';
export { CouchMouseHttpError, type RequestEvent } from './request.ts';
export { Database } from './db.ts';
export { retryConflict, type Stored } from './documents.ts';
export { Mango, type Selector } from './mango.ts';
export { database, Document, type Stats } from './document.ts';
export { type Design } from './design.ts';
export { defineDesign, type View, type ViewOptions, type ViewRow } from './views.ts';
