import Prism from 'prismjs';
import 'prismjs/components/prism-typescript.js';
import 'prismjs/components/prism-jsx.js';
import 'prismjs/components/prism-tsx.js';
import 'prismjs/components/prism-json.js';

Prism.manual = true;
type Piece = { text: string; type: string };
const grammars: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  tsx: 'tsx',
  html: 'markup',
  json: 'json',
  css: 'css',
};
// Render tokens as React text nodes. Multi-line tokens keep their color across the numbered rows.
export function highlightLines(path: string, content: string): Piece[][] {
  const grammar = Prism.languages[grammars[path.split('.').at(-1) ?? '']];
  const rows: Piece[][] = [[]];
  function append(token: string | Prism.Token | Array<string | Prism.Token>, type = '') {
    if (Array.isArray(token)) {
      for (const child of token) append(child, type);
      return;
    }
    if (typeof token !== 'string') {
      append(token.content, token.type);
      return;
    }
    for (const [i, text] of token.split('\n').entries()) {
      if (i) rows.push([]);
      if (text) rows.at(-1)!.push({ text, type });
    }
  }
  append(grammar && content.length <= 65000 ? Prism.tokenize(content, grammar) : content);
  return rows;
}
