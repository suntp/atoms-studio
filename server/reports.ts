import { packSource } from './source-project.ts';
import { arr, obj, str, type Static } from '@earendil-works/pi-schema';
import type { Artifact } from '../shared/types.ts';
import type { LinkSource } from '../shared/workbench.ts';

const text = str();
const facts = arr(obj({ title: text, finding: text, interpretation: text, refs: arr(text) }));
export const reportSchema = obj({
  title: text,
  scope: text,
  conclusion: text,
  findings: facts,
  timeline: arr(obj({ when: text, event: text, refs: arr(text) })),
  limitations: arr(text),
  actions: arr(text),
});
export type AnalysisReport = Static<typeof reportSchema>;
export type Reference = { id: string; title: string; url?: string };

export function reportReferences(sources: LinkSource[], files: string[]): Reference[] {
  return [
    ...sources.map((source, i) => ({ ...source, id: 'S' + (i + 1) })),
    ...files.map((title, i) => ({ title, id: 'A' + (i + 1) })),
  ];
}

export function checkReport(r: AnalysisReport, refs: Reference[]): string[] {
  const issues: string[] = [];
  if (!r.title.trim() || r.title.length > 80 || !r.scope.trim() || !r.conclusion.trim())
    issues.push('Supply a concise title (up to 80 characters), scope and executive conclusion.');
  if (
    r.findings.length < 3 ||
    r.findings.length > 8 ||
    new Set(r.findings.map((f) => f.title.trim())).size !== r.findings.length ||
    new Set(r.findings.map((f) => f.finding.trim())).size !== r.findings.length ||
    r.findings.some((f) => f.finding.trim() === f.interpretation.trim()) ||
    r.findings.some((f) => !f.title.trim() || !f.finding.trim() || !f.interpretation.trim())
  )
    issues.push(
      'Supply 3–8 distinct, substantive findings, each with a concrete observation and its interpretation.',
    );
  if (![r.limitations, r.actions].every((items) => items.length > 0 && items.every((s) => s.trim())))
    issues.push('Include material uncertainties or counterarguments and concrete next steps.');
  if (r.timeline.some((e) => !e.when.trim() || !e.event.trim())) issues.push('Complete each timeline entry.');
  const used = new Set<string>();
  const allowed = new Set(refs.map((s) => s.id));
  for (const row of [...r.findings, ...r.timeline]) {
    if (refs.length && !row.refs.length)
      issues.push('Cite the evidence ID(s) for each finding and milestone.');
    for (const id of row.refs) {
      if (!allowed.has(id)) issues.push('Unknown evidence ID: ' + id.slice(0, 50));
      used.add(id);
    }
  }
  if (used.size < Math.min(2, refs.length))
    issues.push('Ground the analysis in more than one supplied source when available.');
  if (Buffer.byteLength(JSON.stringify(r)) > 36_000) issues.push('Keep the structured report within 36 KB.');
  return [...new Set(issues)].slice(0, 5);
}

const html = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const md = (s: string) => s.replace(/[\\[\]<>*_]/g, '\\$&');
const safeUrl = (s: string) => s.replace(/[<>\\\s]/g, encodeURIComponent);
import type { DeltaLine } from './report-editions.ts';
export function renderReport(
  r: AnalysisReport,
  refs: Reference[],
  asOf: string,
  window: string | null = null,
  delta: DeltaLine[] = [],
) {
  const dateline = window ? '覆盖 ' + window : '资料截至 ' + asOf;
  const cited = new Set([...r.findings, ...r.timeline].flatMap((f) => f.refs));
  const bibliography = refs.filter((ref) => cited.has(ref.id));
  const links = (ids: string[], format: 'md' | 'html') =>
    [...new Set(ids)]
      .map((id) => {
        const ref = bibliography.find((x) => x.id === id)!;
        if (format === 'html') return '<a href="#ref-' + id + '">' + id + '</a>';
        return ref.url ? '[' + id + '](<' + safeUrl(ref.url) + '>)' : '(' + id + ' · ' + md(ref.title) + ')';
      })
      .join(' ');
  const markdown = [
    '# ' + md(r.title),
    dateline + ' · ' + md(r.scope),
    ...(delta.length
      ? [
          '## 与上一期相比',
          ...delta.map(
            (d) =>
              '**' +
              md(d.label) +
              '**　' +
              md(d.text) +
              ' ' +
              (d.sources ?? [])
                .map((s) => (s.url ? '[' + md(s.title) + '](<' + safeUrl(s.url) + '>)' : md(s.title)))
                .join(' · '),
          ),
        ]
      : []),
    '## 核心结论',
    md(r.conclusion),
    ...r.findings.flatMap((f) => [
      '## ' + md(f.title),
      md(f.finding) + ' ' + links(f.refs, 'md'),
      md(f.interpretation),
    ]),
    ...(r.timeline.length
      ? [
          '## 关键时间线',
          r.timeline
            .map((t) => '- **' + md(t.when) + '**　' + md(t.event) + ' ' + links(t.refs, 'md'))
            .join('\n'),
        ]
      : []),
    '## 局限与不同解释',
    r.limitations.map((s) => '- ' + md(s)).join('\n'),
    '## 行动建议',
    r.actions.map((s) => '- ' + md(s)).join('\n'),
    '## 资料来源',
    bibliography.length
      ? bibliography
          .map(
            (s) =>
              '- ' + s.id + ' · ' + (s.url ? '[' + md(s.title) + '](<' + safeUrl(s.url) + '>)' : md(s.title)),
          )
          .join('\n')
      : '本次没有可核验的外部来源或附件，结论基于输入材料与分析假设。',
  ].join('\n\n');
  const section = (id: string, name: string, content: string) =>
    '<section id="' + id + '"><h2>' + html(name) + '</h2>' + content + '</section>';
  const list = (items: string[]) => '<ul>' + items.map((s) => '<li>' + html(s) + '</li>').join('') + '</ul>';
  const nav = r.findings.map((f, i) => '<a href="#finding-' + i + '">' + html(f.title) + '</a>');
  if (delta.length) nav.unshift('<a href="#edition-delta">与上一期相比</a>');
  if (r.timeline.length) nav.push('<a href="#timeline">关键时间线</a>');
  nav.push(
    '<a href="#limits">局限与不同解释</a>',
    '<a href="#actions">行动建议</a>',
    '<a href="#sources">资料来源</a>',
  );
  const article =
    '<main><header><p class="date">研究报告　/　' +
    html(dateline) +
    '</p><h1>' +
    html(r.title) +
    '</h1><p>' +
    html(r.scope) +
    '</p></header>' +
    '<div class="layout"><nav aria-label="报告目录"><h2>目录</h2>' +
    nav.join('') +
    '</nav><article>' +
    (delta.length
      ? section(
          'edition-delta',
          '与上一期相比',
          delta
            .map(
              (d) =>
                '<p><strong>' +
                html(d.label) +
                '</strong>　' +
                html(d.text) +
                '</p>' +
                (d.sources?.length
                  ? '<ul>' +
                    d.sources
                      .map(
                        (s) =>
                          '<li><small>' +
                          html(s.title) +
                          (s.url ? ' · ' + html(s.url) : '') +
                          '</small></li>',
                      )
                      .join('') +
                    '</ul>'
                  : ''),
            )
            .join(''),
        )
      : '') +
    section('conclusion', '核心结论', '<blockquote>' + html(r.conclusion) + '</blockquote>') +
    r.findings
      .map((f, i) =>
        section(
          'finding-' + i,
          f.title,
          '<p>' +
            html(f.finding) +
            '</p><p>' +
            html(f.interpretation) +
            '</p><small>' +
            links(f.refs, 'html') +
            '</small>',
        ),
      )
      .join('') +
    (r.timeline.length
      ? section(
          'timeline',
          '关键时间线',
          '<ol>' +
            r.timeline
              .map(
                (t) =>
                  '<li><strong>' +
                  html(t.when) +
                  '</strong>　' +
                  html(t.event) +
                  ' <small>' +
                  links(t.refs, 'html') +
                  '</small></li>',
              )
              .join('') +
            '</ol>',
        )
      : '') +
    section('limits', '局限与不同解释', list(r.limitations)) +
    section('actions', '行动建议', list(r.actions)) +
    section(
      'sources',
      '资料来源',
      bibliography.length
        ? '<ol>' +
            bibliography
              .map(
                (s) =>
                  '<li id="ref-' +
                  s.id +
                  '"><strong>' +
                  s.id +
                  '</strong>　' +
                  html(s.title) +
                  (s.url ? '<br><small>' + html(s.url) + '</small>' : '') +
                  '</li>',
              )
              .join('') +
            '</ol>'
        : '<p>本次没有可核验的外部来源或附件，结论基于输入材料与分析假设。</p>',
    ) +
    '</article></div></main>';
  const references = Object.fromEntries(bibliography.map((ref) => [ref.id, ref.title]));
  const navigation = `function installNavigation(references) {
  for (const link of document.querySelectorAll('a[href^="#"]')) {
    const target = link.getAttribute('href').slice(1);
    if (target.startsWith('ref-') && references[target.slice(4)]) link.title = references[target.slice(4)];
    link.addEventListener('click', event => {
      event.preventDefault();
      document.getElementById(target)?.scrollIntoView({ block: 'start' });
    });
  }
}`;
  const files = [
    {
      path: 'src/page.html',
      content: article.replace(
        />(?=<(?:article|div|section|nav|h[1-3]|ol|ul|li|p|blockquote|footer)\b)/g,
        '>\n',
      ),
    },
    { path: 'src/styles.css', content: reportStyle },
    { path: 'src/components/navigation.js', content: 'export ' + navigation + '\n' },
    { path: 'src/data/references.json', content: JSON.stringify(references, null, 2) + '\n' },
    {
      path: 'src/main.ts',
      content:
        "import { installNavigation } from './components/navigation.js';\nimport references from './data/references.json';\n\ninstallNavigation(references);\n",
    },
  ];
  const artifact: Artifact = {
    title: r.title,
    summary: r.conclusion.slice(0, 550),
    html: files[0].content,
    css: reportStyle,
    js: navigation + '\ninstallNavigation(' + JSON.stringify(references) + ');',
    source: packSource(files),
  };
  return { markdown, artifact };
}
const reportStyle = [
  '*{box-sizing:border-box} main{max-width:1040px;margin:auto;padding:clamp(18px,5vw,64px);background:#fcfaf5;color:#162e30;font:16px/1.75 system-ui,sans-serif;overflow-wrap:anywhere}',
  'header{padding:0 0 22px;border-bottom:3px solid #18584f} .date,small{font-size:.82rem;color:#486961} h1,h2,blockquote{font-family:Georgia,serif} h1{font-size:clamp(30px,6vw,56px);line-height:1.12;margin:12px 0} h2{font-size:1.38rem;line-height:1.4} p,blockquote{margin:.7em 0}',
  '.layout{display:grid;grid-template-columns:minmax(130px,1fr) minmax(0,3fr);gap:clamp(20px,5vw,48px);align-items:start} nav{padding:20px 0} nav a{display:block;margin:.6em 0} a{color:#086858} section{padding:16px 0;border-bottom:1px solid #cbd9ce;scroll-margin-top:1em} section:target,li:target{background:#edf4ea} blockquote{font-size:1.19rem;border-left:3px solid #268070;padding-left:1em} li{margin:.5em 0} ol,ul{padding-left:1.45em} small a{margin-right:.35em}',
  '@media(max-width:620px){.layout{display:block} nav{padding:8px 0;border-bottom:1px solid #cbd9ce} nav a{display:inline-block;margin:.2em 1em .2em 0}}',
].join('\n');
