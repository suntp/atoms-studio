import assert from 'node:assert/strict';
import { measureModelInput } from '../server/tokens.ts';
import { test } from 'node:test';
import { Store } from '../server/store.ts';
import { compileProject } from '../server/source-project.ts';
import { diagnose } from '../server/validation.ts';
import { nextOccurrence } from '../server/workspace-data.ts';
import { startScheduler } from '../server/scheduler.ts';
import { agentInstructions } from '../server/prompt.ts';
import { officialMarket } from '../shared/market.ts';
const model = 'gpt-6.2-sol' as const;
const input = { requestId: 'first', baseId: null, choice: 'default' as const, model, prompt: '构建计数器' };
const files = [
  { path: 'src/page.html', content: '<main><h1 id="title">计数</h1><button id="add">加一</button></main>' },
  { path: 'src/styles.css', content: '@import "./theme/palette.css";' },
  { path: 'src/theme/palette.css', content: 'h1 {color: navy}' },
  {
    path: 'src/main.ts',
    content: "import {label} from './data/label'; document.querySelector('button')!.title=label;",
  },
  { path: 'src/data/label.ts', content: 'export const label: string = "增加";' },
];
test('compiled project, manual versions and queued follow-ups share the correct source and state', async (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id,
    other = db.visitor(undefined).id,
    p = db.createProject(owner, '页面');
  const first = db.admit(owner, p.id, input);
  const later = {
    ...input,
    requestId: 'next',
    enqueue: true,
    prompt: '再改颜色',
    uploads: [{ name: 'later.txt', text: 'later' }],
  };
  const second = db.admit(owner, p.id, later);
  assert.deepEqual(
    db.pending().map((r) => r.id),
    [first],
  );
  assert.deepEqual(db.documentNames(p.id), []);
  const app = await compileProject('页面', '由多个模块构建', files);
  assert.deepEqual(diagnose(app), []);
  assert.match(app.js, /增加/);
  assert.match(app.css, /navy/);
  const r = db.pending()[0],
    v1 = db.commit(r, db.stage(r, app));
  db.saveState(owner, v1, { count: 3 }, 0);
  db.drain(first);
  assert.equal(db.pending()[0].baseId, v1);
  db.startRun(second);
  assert.equal(db.workspace.read(p.id, 'later.txt'), 'later');
  assert.equal(db.admit(owner, p.id, later), second);
  db.drain(second);
  const edits = [{ selector: '#app #title', texts: { 0: '今日计数' }, styles: { 'border-radius': '12px' } }];
  const v2 = db.editPreview(owner, v1, 'manual', edits);
  assert.equal(db.editPreview(owner, v1, 'manual', edits), v2);
  assert.throws(() => db.editPreview(other, v2, 'wrong', edits));
  assert.throws(() => db.editPreview(owner, v1, 'stale', []));
  const edited = db.version(owner, v2);
  assert.equal(
    edited.state.value &&
      typeof edited.state.value === 'object' &&
      (edited.state.value as { count: number }).count,
    3,
  );
  assert.deepEqual(
    JSON.parse(edited.artifact.source!.files.find((f) => f.path === 'src/atoms/visual-edits.json')!.content),
    edits,
  );
  assert.equal(db.version(owner, v1).artifact.source!.edits.length, 0);
  assert.ok(edited.artifact.source!.files.some((f) => f.path === 'src/data/label.ts'));
  const stale = { ...input, requestId: 'stale-after-queue', enqueue: true };
  assert.throws(() => db.admit(owner, p.id, stale), /刷新/);
  db.admit(owner, p.id, { ...stale, followLatest: true });
  assert.equal(db.pending()[0].baseId, v2);
  await assert.rejects(
    compileProject(
      'bad',
      '',
      files.map((f) => (f.path === 'src/main.ts' ? { ...f, content: "import 'node:fs'" } : f)),
    ),
    /相对导入/,
  );
});
test('custom schedule creates independent chats and anchors a monthly interval across short months', (t) => {
  const before = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'unit-test';
  const db = new Store(':memory:'),
    scheduler = startScheduler(db, () => {});
  t.after(() => {
    scheduler.close();
    db.close();
    if (before === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = before;
  });
  const owner = db.visitor(undefined).id,
    start = Date.now() + 60000;
  const spec = {
    projectId: '',
    target: 'new' as const,
    prompt: '定时报到',
    model,
    frequency: 'minutely' as const,
    every: 3,
    start,
    zone: 'Asia/Taipei',
  };
  db.workspace.schedule(owner, spec, 'new');
  scheduler.tick(start);
  const first = db.workspace.schedules(owner)[0];
  assert.ok(first.lastProjectId);
  assert.equal(first.nextAt, start + 180000);
  scheduler.tick(start);
  assert.equal(db.projects(owner).length, 1);
  scheduler.tick(first.nextAt!);
  assert.equal(db.projects(owner).length, 2);
  assert.notEqual(db.workspace.schedules(owner)[0].lastProjectId, first.lastProjectId);
  const [earlier] = db.pending();
  assert.equal(db.pending().length, 1);
  const edition = db.editions.context(earlier.id)!;
  assert.equal(edition.previous, null);
  const firstSnapshot = { title: '首报', conclusion: '观察', findings: [], sources: [] };
  db.answer(earlier, '首报', undefined, true);
  db.editions.save(earlier.id, edition, firstSnapshot);
  db.drain(earlier.id);
  const [later] = db.pending();
  assert.notEqual(earlier.projectId, later.projectId);
  assert.deepEqual(db.editions.context(later.id)?.previous, { at: start, snapshot: firstSnapshot });
  const jan = Date.parse('2028-01-31T01:00:00Z');
  assert.equal(
    nextOccurrence(
      { ...spec, frequency: 'monthly', start: jan, every: 1 },
      Date.parse('2028-02-29T01:00:00Z'),
    ),
    Date.parse('2028-03-31T01:00:00Z'),
  );
});
test('installed skills are isolated, frozen at admission and read by Pi only when invoked', async (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id,
    other = db.visitor(undefined).id;
  const market = db.workspace.market,
    skill = {
      id: 'house-style',
      name: '文风',
      description: '品牌用语',
      instructions: '用简短句子。\n保留单位。',
    };
  assert.deepEqual(market.sources(owner), [officialMarket]);
  market.source(owner, officialMarket, false);
  assert.deepEqual(market.sources(other), [officialMarket]);
  market.save(owner, skill, 'custom');
  const prefs = db.workspace.preferences(owner),
    meter = db.contextMeter(null, prefs, model);
  assert.ok(meter.next!.setup[model].skillTokens! > 0);
  assert.equal(meter.next!.setup[model].skillCount, 1);
  const p = db.createProject(owner, '指南');
  db.admit(owner, p.id, input);
  const active = db.pending()[0],
    frozen = db.policy(active);
  const prefix = agentInstructions(frozen.installed, frozen.skills);
  assert.match(prefix, /文风/);
  assert.match(prefix, /品牌用语/);
  assert.ok(!prefix.includes(skill.instructions));
  assert.ok(!agentInstructions(frozen.installed, [skill]).includes(skill.instructions));
  assert.ok(!JSON.stringify(prefs).includes(skill.instructions));
  market.save(owner, { ...skill, instructions: '下一次启用才可见。' }, 'custom');
  market.change(owner, skill.id, 'disable');
  const path = '/atoms/skills/installed/' + skill.id + '/SKILL.md';
  const read = (path: string, offset?: number) =>
    db.skills.read(db, active, frozen, { path, offset }, 'call1');
  const docs = await read(path);
  assert.deepEqual(docs, [{ type: 'text', text: skill.instructions }]);
  assert.deepEqual(await read(path, 2), [{ type: 'text', text: '保留单位。' }]);
  assert.match(prefix, /<available_skills>/);
  assert.ok(prefix.includes(path));
  await assert.rejects(read('/atoms/skills/installed/unknown/SKILL.md'));
  const tokens = measureModelInput({
    input: [
      { type: 'function_call', name: 'read', arguments: JSON.stringify({ path }), call_id: 'call1' },
      { type: 'function_call_output', call_id: 'call1', output: JSON.stringify(docs) },
    ],
  });
  assert.ok(tokens.parts.skills > 0);
  assert.equal(db.workspace.preferences(owner).skills, undefined);
  assert.equal(db.workspace.preferences(other).skills, undefined);
});

test('a marketplace manifest can explicitly declare skills relative to its repository root', async (t) => {
  const { remoteDocs } = await import('../server/market.ts');
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/.claude-plugin/marketplace.json'))
      return Response.json({ plugins: [{ name: 'writing', source: './', skills: ['./skills/voice'] }] });
    if (url.endsWith('/skills/voice/SKILL.md'))
      return new Response(
        '---\nname: editorial-voice\ndescription: >-\n  A writing style\n  for reports.\n---\nUse plain language.',
      );
    return new Response('', { status: 404 });
  };
  const docs = await remoteDocs('unit-fixture/root-market', 'writing');
  assert.match(docs[0].instructions, /Use plain language/);
  assert.equal(docs[0].name, 'editorial-voice');
  assert.equal(docs[0].description, 'A writing style for reports.');
});

test('syntax highlighting preserves every character and the colors of multiline tokens', async () => {
  const { highlightLines } = await import('../src/source-highlighting.ts');
  const code = '/* one\n   two */\nexport const value: number = 2;\n';
  const lines = highlightLines('src/main.ts', code);
  assert.equal(lines.map((row) => row.map((t) => t.text).join('')).join('\n'), code);
  assert.equal(lines[1][0].type, 'comment');
  assert.ok(lines[2].some((t) => t.type === 'keyword' && t.text === 'export'));
});

test('saved source batches survive calls, enforce paths, and clear on new guidance', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id,
    p = db.createProject(owner, '草稿');
  const id = db.admit(owner, p.id, {
      requestId: 'new',
      baseId: null,
      choice: 'default',
      model: 'gpt-6.2-sol',
      prompt: '生成网页',
    }),
    r = db.activeWork(id);
  db.writeSourceDraft(r, [{ path: 'src/page.html', content: '<main>草稿</main>' }]);
  db.writeSourceDraft(r, [{ path: 'src/styles.css', content: 'main{margin:0}' }]);
  assert.throws(() => db.writeSourceDraft(r, [{ path: 'index.html', content: 'bad' }]), /index.html/);
  assert.deepEqual(
    db.sourceDraft(id).map((f) => f.path),
    ['src/page.html', 'src/styles.css'],
  );
  db.guidance.accept(db, owner, p.id, id, 'update', '改为书架');
  assert.deepEqual(db.sourceDraft(id), []);
});
