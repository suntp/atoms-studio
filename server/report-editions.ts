import type { DatabaseSync } from 'node:sqlite';
import { arr, int, obj, oneOf, str, type Static } from '@earendil-works/pi-schema';
import type { AnalysisReport, Reference } from './reports.ts';
import type { LinkSource } from '../shared/workbench.ts';

const judgment = oneOf(['unchanged', 'changed'] as const);
export const comparisonSchema = obj({
  overall: judgment,
  reason: str(),
  topics: arr(obj({ current: int(), previous: int(), evidence: judgment, conclusion: judgment })),
});
export type Comparison = Static<typeof comparisonSchema>;
type Finding = { title: string; finding: string; interpretation: string; refs: Reference[] };
export type Edition = { title: string; conclusion: string; findings: Finding[]; sources: Reference[] };
export type EditionContext = {
  series: string;
  at: number;
  previous: { at: number; snapshot: Edition | null } | null;
};
export type DeltaLine = { label: string; text: string; sources?: Reference[] };
const clean = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
function key(ref: Reference) {
  if (!ref.url) return 'file:' + clean(ref.title);
  try {
    const u = new URL(ref.url);
    u.hash = '';
    for (const k of [...u.searchParams.keys()])
      if (/^utm_|^(fbclid|gclid)$/i.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    return u.href;
  } catch {
    return ref.url;
  }
}
function unique(refs: Reference[]) {
  return [...new Map(refs.map((r) => [key(r), r])).values()];
}
export function snapshot(r: AnalysisReport, refs: Reference[]): Edition {
  const lookup = (ids: string[]) => unique(refs.filter((s) => ids.includes(s.id)));
  return {
    title: r.title,
    conclusion: r.conclusion,
    findings: r.findings.map((f) => ({ ...f, refs: lookup(f.refs) })),
    sources: lookup([...r.findings, ...r.timeline].flatMap((f) => f.refs)),
  };
}
// Earlier releases already saved this renderer's Markdown. Recover only its labeled fields.
function legacy(body: string, links: LinkSource[]): Edition | null {
  const sections = body.split(/^## /m),
    findings: Finding[] = [];
  const title = sections[0]?.split('\n')[0]?.replace(/^# /, '');
  let conclusion = '';
  const unescape = (s: string) => s.replace(/\\([\\[\]<>*_])/g, '$1');
  for (const part of sections.slice(1)) {
    const [name, ...lines] = part.trim().split('\n'),
      blocks = lines
        .join('\n')
        .trim()
        .split(/\n\s*\n/);
    if (name === '核心结论') {
      conclusion = unescape(blocks.join(' '));
      continue;
    }
    if (['关键时间线', '局限与不同解释', '行动建议', '资料来源'].includes(name) || blocks.length < 2)
      continue;
    const refs: Reference[] = [];
    const observation = blocks[0].replace(/\[(S\d+)\]\(<(https?:\/\/[^>]+)>\)/g, (_, id, url) => {
      const source = links.find((s) => s.url === url);
      refs.push({ id, title: source?.title || url, url });
      return '';
    });
    findings.push({
      title: unescape(name),
      finding: unescape(observation.trim()),
      interpretation: unescape(blocks.slice(1).join(' ')),
      refs,
    });
  }
  if (!title || !conclusion || !findings.length) return null;
  // Include citations used only in the timeline.
  const sources = [...body.matchAll(/\[(S\d+)\]\(<(https?:\/\/[^>]+)>\)/g)].map(([, id, url]) => ({
    id,
    url,
    title: links.find((s) => s.url === url)?.title || url,
  }));
  return { title: unescape(title), conclusion, findings, sources: unique(sources) };
}
export class ReportEditions {
  constructor(private db: DatabaseSync) {}
  context(run: string): EditionContext | null {
    const row = this.db
      .prepare(
        'SELECT s.schedule_id AS series,r.client_request_id AS key,r.created_at AS at,r.rowid AS seq FROM schedule_runs s JOIN runs r ON r.id=s.run_id WHERE r.id=?',
      )
      .get(run);
    if (!row) return null;
    const previous = this.db
      .prepare(
        `SELECT e.snapshot,e.occurrence,r.created_at AS at,r.client_request_id AS key,COALESCE(r.report_body,r.assistant_summary) AS body,r.sources_json AS links
       FROM schedule_runs s JOIN runs r ON r.id=s.run_id LEFT JOIN report_editions e ON e.run_id=r.id
       WHERE s.schedule_id=? AND r.rowid<? AND r.status='succeeded' AND r.kind='report' ORDER BY r.rowid DESC LIMIT 1`,
      )
      .get(row.series, row.seq);
    const occurrence = (key: unknown, at: unknown) =>
      Number(String(key).match(/:(\d{10,16})$/)?.[1]) || Number(at);
    return {
      series: String(row.series),
      at: occurrence(row.key, row.at),
      previous: previous
        ? {
            at: Number(previous.occurrence) || occurrence(previous.key, previous.at),
            snapshot: previous.snapshot
              ? JSON.parse(String(previous.snapshot))
              : legacy(String(previous.body || ''), JSON.parse(String(previous.links))),
          }
        : null,
    };
  }
  save(run: string, context: EditionContext, report: Edition) {
    this.db
      .prepare(
        'INSERT INTO report_editions(run_id,series,occurrence,snapshot) VALUES(?,?,?,?) ON CONFLICT(run_id) DO NOTHING',
      )
      .run(run, context.series, context.at, JSON.stringify(report));
  }
}
export function guidePrevious(e: Edition) {
  return {
    overall: e.conclusion,
    topics: e.findings.map((f, i) => ({
      id: i + 1,
      title: f.title,
      evidence: f.finding,
      conclusion: f.interpretation,
      sources: f.refs.map(key),
    })),
  };
}
export function compareEditions(ctx: EditionContext, current: Edition, compare?: Comparison): DeltaLine[] {
  const prev = ctx.previous;
  if (!prev) return [{ label: '首次出刊', text: '本期已保存为下一期的对照基线。' }];
  if (!prev.snapshot)
    return [{ label: '上期记录', text: '上期缺少可拆分的研究字段。本期已保存证据与结论，供下期逐项对照。' }];
  const old = prev.snapshot;
  if (
    !compare ||
    !compare.reason.trim() ||
    compare.reason.length > 600 ||
    compare.topics.length !== current.findings.length
  )
    throw new Error(
      'Supply an overall change assessment, a brief rationale and one topic match per current finding.',
    );
  const used = new Set<number>(),
    mapped = new Map<number, Comparison['topics'][number]>();
  for (const c of compare.topics) {
    if (
      c.current < 1 ||
      c.current > current.findings.length ||
      mapped.has(c.current) ||
      c.previous < 0 ||
      c.previous > old.findings.length ||
      (c.previous && used.has(c.previous))
    )
      throw new Error(
        'Use unique 1-based current and previous topic IDs; previous=0 represents a new topic.',
      );
    mapped.set(c.current, c);
    if (c.previous) used.add(c.previous);
  }
  const lines: DeltaLine[] = [];
  const date = (n: number) => new Date(n).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  lines.push({
    label: '对照期次',
    text: date(prev.at) + ' · ' + old.title + ' → ' + date(ctx.at) + ' · ' + current.title,
  });
  const overall = compare.overall === 'changed' && clean(old.conclusion) !== clean(current.conclusion);
  lines.push({ label: overall ? '核心结论有变化' : '核心结论延续', text: compare.reason });
  if (overall)
    lines.push({ label: '上期结论', text: old.conclusion }, { label: '本期结论', text: current.conclusion });
  const adds = current.sources.filter((s) => !old.sources.some((o) => key(s) === key(o)));
  const drops = old.sources.filter((s) => !current.sources.some((o) => key(s) === key(o)));
  for (const [label, items] of [
    ['本期新增引用', adds],
    ['上期引用、本期未引用', drops],
  ] as const)
    if (items.length) lines.push({ label, text: items.length + ' 项', sources: items });
  if (!adds.length && !drops.length) lines.push({ label: '引用来源', text: '两期引用的来源相同。' });
  let stable = 0;
  for (const [i, now] of current.findings.entries()) {
    const rel = mapped.get(i + 1)!,
      prior = old.findings[rel.previous - 1];
    if (!prior) {
      lines.push({
        label: '新跟踪 · ' + now.title,
        text: now.finding + ' ' + now.interpretation,
        sources: now.refs,
      });
      continue;
    }
    const differentSources = now.refs.map(key).sort().join('\n') !== prior.refs.map(key).sort().join('\n');
    const changedEvidence = rel.evidence === 'changed' && clean(prior.finding) !== clean(now.finding);
    const changedView =
      rel.conclusion === 'changed' && clean(prior.interpretation) !== clean(now.interpretation);
    if (changedEvidence || differentSources)
      lines.push(
        { label: now.title + ' · 上期证据', text: prior.finding, sources: prior.refs },
        { label: now.title + ' · 本期证据', text: now.finding, sources: now.refs },
      );
    if (changedView)
      lines.push(
        { label: now.title + ' · 上期判断', text: prior.interpretation, sources: prior.refs },
        { label: now.title + ' · 本期判断', text: now.interpretation, sources: now.refs },
      );
    if (!changedEvidence && !differentSources && !changedView) stable++;
  }
  for (const [i, f] of old.findings.entries())
    if (!used.has(i + 1))
      lines.push({ label: '本期未覆盖 · ' + f.title, text: f.interpretation, sources: f.refs });
  if (stable) lines.push({ label: '延续跟踪', text: stable + ' 项议题的证据与判断均无实质变化。' });
  return lines;
}
