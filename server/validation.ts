import { createHash } from 'node:crypto';
import { parse } from 'acorn';
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import type { Artifact, Json } from '../shared/types.ts';
import { PublicError } from './config.ts';

const allowedTags = new Set(
  'a article aside b blockquote br button caption code col colgroup datalist dd details dialog div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i input label legend li main mark nav ol option output p pre progress section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr ul meter'.split(
    ' ',
  ),
);
const allowedAttributes = new Set(
  'class id style title role lang dir tabindex type name value placeholder min max step checked selected disabled readonly multiple required maxlength minlength rows cols for scope colspan rowspan hidden open aria-label autocomplete href data-key'.split(
    ' ',
  ),
);
function inspectElement(node: DefaultTreeAdapterTypes.Element, issues: Set<string>) {
  if (!allowedTags.has(node.tagName)) issues.add(`HTML 标签 <${node.tagName}> 不在单页工具范围内`);
  for (const attr of node.attrs) {
    if (!allowedAttributes.has(attr.name) && !/^(aria|data)-[\w-]+$/.test(attr.name))
      issues.add(`HTML 属性 ${attr.name} 不受支持`);
    if (attr.name === 'href' && !attr.value.startsWith('#')) issues.add('导航链接只支持页内锚点');
    if (attr.name === 'style' && /url\s*\(|@import/i.test(attr.value)) issues.add('内联样式须使用本地 CSS');
  }
}
export function diagnose(a: Artifact): string[] {
  const issues = new Set<string>();
  if (!a.title.trim() || a.title.length > 80 || a.summary.length > 600) issues.add('标题或摘要超出限制');
  if (!a.html.trim()) issues.add('需要可预览的页面内容');
  if (Buffer.byteLength(JSON.stringify([a.title, a.summary, a.html, a.css, a.js])) > 80_000)
    return ['候选超过 80 KB，请缩小本轮改动'];
  const fragment = parseFragment(a.html);
  if (!fragment.childNodes.some((node) => 'tagName' in node)) issues.add('HTML 缺少可见元素');
  const nodes = [...fragment.childNodes];
  while (nodes.length && issues.size < 8) {
    const node = nodes.pop()!;
    if ('tagName' in node) {
      inspectElement(node, issues);
      nodes.push(...node.childNodes);
    }
  }
  if (/@import\b|url\s*\(/i.test(a.css)) issues.add('CSS 仅使用内嵌样式、渐变和系统字体');
  try {
    parse(a.js, { ecmaVersion: 'latest', sourceType: 'script' });
  } catch (error) {
    issues.add(`JavaScript 语法错误：${error instanceof Error ? error.message.slice(0, 160) : '无法解析'}`);
  }
  return [...issues].slice(0, 8);
}
export function artifactHash(a: Artifact) {
  return createHash('sha256')
    .update(
      JSON.stringify(
        a.source
          ? [a.title, a.summary, a.html, a.css, a.js, a.source]
          : [a.title, a.summary, a.html, a.css, a.js],
      ),
    )
    .digest('hex');
}
export function stateJson(value: Json) {
  const encoded = JSON.stringify(value);
  if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > 48_000)
    throw new PublicError(413, '应用数据最多可保存 48 KB。');
  return encoded;
}
