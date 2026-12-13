// This tiny app is the input for the minification test. It prints the
// design name and generated map so the test can inspect the built version.

import { Document, database } from '../../src/index.ts';
import { models } from '../../src/document.ts';

@database('blog', 'Article')
class Article extends Document {
	published!: boolean;
	title!: string;
	date!: string;
	static titles = this.filter((doc) => doc.published).map((doc) => ({
		key: doc.date,
		value: doc.title
	}));
}

console.log(JSON.stringify({ design: models.get(Article)?.design, map: Article.titles.source }));
