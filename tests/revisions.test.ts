import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { Store } from '../server/store.ts';
import { verifiedResult } from '../server/verification.ts';
import type { BrowserReading, RevisionInput } from '../shared/revision.ts';
import { compareEditions, snapshot } from '../server/report-editions.ts';
import { renderReport, type AnalysisReport } from '../server/reports.ts';

const model = 'gpt-6.2-sol';
const pick: RevisionInput = {
  element: { selector: '#app #go', tag: 'button', text: '保存' },
  action: 'inspect',
  expectedText: '提交',
  state: {},
};
test('one authorized review queues two linked agents once even after promotion; budget and tools stay with their role', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const original = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'unit-fixture';
  t.after(() => {
    if (original === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = original;
  });
  const owner = db.visitor(undefined).id,
    phone = db.visitor(undefined).id,
    p = db.createProject(owner, '手机测试').id;
  const req = {
    requestId: 'initial',
    choice: 'default' as const,
    model,
    baseId: null,
    prompt: '保存按钮',
  } as const;
  db.admit(owner, p, req);
  const base = db.pending()[0];
  const art = { title: '按钮', summary: '首版', html: '<button id="go">保存</button>', css: '', js: '' };
  const version = db.commit(base, db.stage(base, art));
  db.drain(base.id);
  const id = randomUUID(),
    secret = randomBytes(32).toString('base64url');
  db.mobile.issue(owner, p, id, secret);
  const claim = db.mobile.claim(phone, id, secret);
  assert.ok(claim.phase === 'claimed');
  db.mobile.approve(owner, p, id, claim.code, 'control');
  const body = {
    ...pick,
    requestId: randomUUID(),
    versionId: version,
    verdict: 'changes',
    expectedRevision: 0,
    note: '改成提交',
    width: 390,
    height: 520,
  };
  assert.throws(() => db.revisions.submit(db, owner, id, body));
  assert.throws(() =>
    db.revisions.submit(db, phone, id, { ...body, element: { ...pick.element, selector: 'body' } }),
  );
  db.revisions.submit(db, phone, id, body);
  const build = db.pending()[0];
  db.submission(build.id, 8);
  db.revisions.tool(build.id, 'b1', 'readVersion');
  db.reserve(build, 200);
  db.settleAttempt(build, model, { input: 20, output: 5, cacheRead: 0, cacheWrite: 0 }, false);
  db.commit(build, db.stage(build, { ...art, html: '<button id="go">提交</button>' }));
  db.drain(build.id);
  // A lost HTTP response can be retried after the submitted version is no longer current.
  db.revisions.submit(db, phone, id, body);
  const verify = db.pending()[0];
  assert.equal(db.runHistory(owner, p).items.length, 3);
  assert.throws(() => db.revisions.submit(db, phone, id, { ...body, note: '另一项修改' }));
  db.submission(verify.id, 8);
  assert.equal(db.revisions.ticket(verify.id)?.submission, 8);
  const cards = db.revisions.latest(p);
  assert.deepEqual(
    cards.map((x) => x.agent.role),
    ['builder', 'verifier'],
  );
  assert.deepEqual(
    cards.map((x) => x.agent.candidate),
    [2, 2],
  );
  assert.equal(cards[0].agent.calls, 1);
  assert.ok(cards[0].agent.billed > 0);
  assert.deepEqual(
    cards[0].agent.tools.map((t) => t.name),
    ['readVersion'],
  );
  assert.equal(cards[1].agent.billed, 0);
  db.drain(verify.id, '复测服务下线');
  assert.equal(db.revisions.agent(verify.id)?.result, 'inconclusive');
});
test('an unsupported pass cannot overrule missing expected text, unchanged observations or an unrepeatable original', () => {
  const view: BrowserReading = {
    found: true,
    tag: 'button',
    text: '保存',
    visible: true,
    x: 0,
    y: 0,
    width: 42,
    height: 32,
    styles: {},
    overflow: false,
    pageText: '保存',
  };
  const old = { before: view, after: view, clicked: false, errors: 0 };
  const candidate = { ...old, after: { ...view, text: '确定' } };
  assert.equal(verifiedResult(pick, { original: old, candidate }, 'pass').result, 'fail');
  assert.equal(
    verifiedResult(
      { ...pick, action: 'auto', expectedText: '' },
      { original: old, candidate, action: 'click' },
      'pass',
    ).result,
    'fail',
  );
  assert.equal(
    verifiedResult({ ...pick, expectedText: '' }, { original: old, candidate: old }, 'pass').result,
    'inconclusive',
  );
  assert.equal(
    verifiedResult(pick, { original: old, candidate: { ...old, after: { ...view, text: '提交' } } }, 'pass')
      .result,
    'pass',
  );
  assert.equal(
    verifiedResult(
      { ...pick, element: { ...pick.element, text: '不同记录' } },
      { original: old, candidate },
      'pass',
    ).result,
    'inconclusive',
  );
});
test('a recurring edition compares like topics across reordered findings and source IDs, with before/after citations in both outputs', () => {
  const finding = (title: string, finding: string, interpretation: string, ref: string) => ({
    title,
    finding,
    interpretation,
    refs: [ref],
  });
  const r: AnalysisReport = {
    title: '季度读数',
    scope: '试验',
    conclusion: '扩大试用',
    findings: [finding('甲', '试用10人', '可推广', 'S1'), finding('乙', '两周', '稳定', 'S2')],
    timeline: [],
    limitations: ['样本小'],
    actions: ['再观测'],
  };
  const oldRefs = [
    { id: 'S1', title: 'A', url: 'https://example.org/a?utm_source=test' },
    { id: 'S2', title: 'B', url: 'https://example.org/b' },
  ];
  const currentRefs = [
    { id: 'S2', title: 'A', url: 'https://example.org/a' },
    { id: 'S1', title: 'C', url: 'https://example.org/c' },
  ];
  const current = {
    ...r,
    conclusion: '暂缓扩大',
    findings: [finding('乙重新命名', '两周', '稳定', 'S1'), finding('甲', '试用3人', '暂缓推广', 'S2')],
  };
  const original = snapshot(r, oldRefs),
    now = snapshot(current, currentRefs);
  const ctx = { series: 'research', at: 2000000000000, previous: { at: 1999900000000, snapshot: original } };
  const rel = {
    overall: 'changed',
    reason: '样本变化',
    topics: [
      { current: 1, previous: 2, evidence: 'unchanged', conclusion: 'unchanged' },
      { current: 2, previous: 1, evidence: 'changed', conclusion: 'changed' },
    ],
  } as const;
  const comp = { ...rel, topics: [...rel.topics] };
  const delta = compareEditions(ctx, now, comp);
  assert.deepEqual(
    delta.find((l) => l.label === '本期新增引用')?.sources?.map((s) => s.title),
    ['C'],
  );
  assert.deepEqual(
    delta.find((l) => l.label === '上期引用、本期未引用')?.sources?.map((s) => s.title),
    ['B'],
  );
  for (const out of Object.values(renderReport(current, currentRefs, '2033-05-18', null, delta)).map((x) =>
    typeof x === 'string' ? x : x.html,
  ))
    for (const value of ['与上一期相比', '扩大试用', '暂缓扩大', '试用10人', '试用3人', '可推广', '暂缓推广'])
      assert.ok(out.includes(value), value);
  assert.throws(() => compareEditions(ctx, now, { ...comp, topics: [comp.topics[0], comp.topics[0]] }));
  assert.equal(compareEditions({ ...ctx, previous: null }, now)[0].label, '首次出刊');
});
