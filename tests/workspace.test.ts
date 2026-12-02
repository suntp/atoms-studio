import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchMode } from '../server/prompt.ts';
import { ProviderEvents } from '../server/provider-events.ts';
import { Store } from '../server/store.ts';
import { runTerminal } from '../server/terminal.ts';
import { startScheduler } from '../server/scheduler.ts';
import { nextOccurrence } from '../server/workspace-data.ts';
import { defaultPreferences } from '../shared/workbench.ts';
const request = {
  requestId: 'r',
  baseId: null,
  choice: 'default' as const,
  model: 'gpt-6.2-sol' as const,
  prompt: '这个文件有几行？',
};
test('task runtimes may reuse Pi numeric IDs without sharing files, conversation or settings', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const a = db.visitor(undefined).id,
    b = db.visitor(undefined).id,
    p = db.createProject(a, 'one'),
    q = db.createProject(b, 'two');
  const prefs = defaultPreferences();
  prefs.models['gpt-6.2-sol'] = { context: 16000, effort: 'low' };
  db.workspace.savePreferences(a, prefs);
  const run = db.admit(a, p.id, { ...request, uploads: [{ name: 'notes.txt', text: 'red\nblue\n' }] });
  const other = db.admit(b, q.id, request);
  db.taskConversation(run, 1);
  db.taskConversation(other, 1);
  const first = db.bound(1, { runId: run }),
    second = db.bound(1, { runId: other });
  db.submission(run, 2);
  db.submission(other, 2);
  assert.equal(first.id, run);
  assert.notEqual(first.id, second.id);
  assert.equal(db.policy(first).context, 16000);
  assert.equal(db.policy(second).context, 400000);
  assert.equal(db.policy(second).effort, 'high');
  assert.equal(runTerminal(db.workspace, p.id, 'cat notes.txt | wc -l').output.trim(), '2');
  assert.throws(() => runTerminal(db.workspace, q.id, 'cat notes.txt'));
  assert.throws(() => db.workspace.read(p.id, '../notes.txt'));
  db.answer(first, '文件有两行。');
  db.drain(run);
  assert.equal(db.detail(a, p.id).versions.length, 0);
  assert.equal(db.run(a, run).kind, 'chat');
  assert.throws(() => db.run(b, run));
  assert.ok(db.memory(p.id, '', 1000).some((x) => x.assistant === '文件有两行。'));
  const next = db.admit(a, p.id, { ...request, requestId: 'next' });
  db.taskConversation(next, 1);
  db.submission(next, 2);
  assert.throws(() => db.bound(1, { runId: run }));
  assert.equal(db.bound(1, { runId: next }).submissionId, 2);
});
test('a due occurrence is admitted once, survives a busy project and meters cached input correctly', (t) => {
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'unit-test-only';
  const db = new Store(':memory:');
  const clock = startScheduler(db, () => {});
  t.after(() => {
    clock.close();
    db.close();
    if (old === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = old;
  });
  const owner = db.visitor(undefined).id,
    p = db.createProject(owner, 'Clock'),
    start = Date.now() + 60000;
  const id = db.workspace.schedule(owner, {
    projectId: p.id,
    prompt: '提醒我',
    model: 'default',
    frequency: 'once',
    zone: 'Asia/Taipei',
    start,
  });
  const blocker = db.admit(owner, p.id, request);
  clock.tick(start);
  assert.equal(db.workspace.schedules(owner)[0].nextAt, null);
  assert.equal(db.detail(owner, p.id).runs.at(-1)?.waiting, 1);
  db.drain(blocker);
  clock.tick(start);
  clock.tick(start + 1);
  const s = db.workspace.schedules(owner)[0];
  assert.equal(s.id, id);
  assert.equal(s.enabled, false);
  const r = db.pending()[0];
  assert.equal(r.id, s.lastRun);
  assert.equal(db.detail(owner, p.id).runs.length, 2);
  db.reserve(r, 400);
  db.settleAttempt(
    r,
    r.model,
    { input: 100, output: 20, cacheRead: 200, cacheWrite: 0 },
    false,
    'unit-response',
    1,
  );
  const usage = db.workspace.usage(owner);
  assert.equal(usage.days[0].input, 300);
  assert.equal(usage.days[0].cached, 200);
  assert.equal(usage.requests[0].cost, 10420);
  db.reserve(r, 400, true);
  const second = db.workspace.usage(owner).requests.find((row) => row.runId === r.id && row.number === 2)!;
  assert.equal(second.reserved - usage.requests[0].reserved, 20_000);
  const daily = {
    ...s,
    frequency: 'daily' as const,
    start: Date.parse('2026-03-07T14:00:00Z'),
    zone: 'America/New_York',
  };
  assert.equal(new Date(nextOccurrence(daily, daily.start)!).toISOString(), '2026-03-08T13:00:00.000Z');
});
test('only published reasoning summaries reach the client and offline instructions suppress search', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id,
    p = db.createProject(owner, '摘要'),
    id = db.admit(owner, p.id, request),
    events = new ProviderEvents(db);
  events.begin(id);
  for (const key of ['one', 'two']) {
    events.accept(id, { type: 'response.output_item.added', item: { type: 'reasoning', id: key } });
  }
  events.accept(id, { type: 'response.reasoning_text.delta', delta: 'private sentinel' });
  events.accept(id, {
    type: 'response.output_item.done',
    item: { type: 'reasoning', summary: [{ type: 'summary_text', text: '正在比对公开来源。' }] },
  });
  events.flush(id);
  events.release(id);
  assert.equal(db.run(owner, id).reasoningSummary, '正在比对公开来源。');
  assert.equal(db.run(owner, id).trace.filter((entry) => entry.label === '模型正在分析当前输入').length, 1);
  assert.equal(searchMode('不要联网搜索，仅根据附件回答', true), 'disabled');
  assert.equal(searchMode('只回复一句话。不要制作网页或联网。', true), 'disabled');
  assert.equal(searchMode('不要制作网页，请联网搜索官方文档。', true), 'required');
  assert.equal(searchMode('请联网搜索官方文档', true), 'required');
  assert.equal(searchMode('请联网搜索官方文档', false), 'disabled');
});
test('only an empty first provider failure before a search can authorize a retry', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id;
  const usage = { input: 15, output: 4, cacheRead: 0, cacheWrite: 0 };
  for (const [visible, searches, eligible] of [
    ['', 0, true],
    ['部分回复', 0, false],
    ['', 1, false],
  ] as const) {
    const project = db.createProject(owner, '测试响应');
    const id = db.admit(owner, project.id, request);
    const run = db.pending().find((r) => r.id === id)!;
    db.reserve(run, 15);
    db.live(id, visible, '', []);
    db.settleAttempt(run, run.model, usage, true, undefined, searches, true);
    assert.equal(db.hasRetryableFirstAttempt(id), eligible);
    if (eligible) {
      db.reserve(run, 15);
      db.settleAttempt(run, run.model, usage, false);
      assert.ok(db.run(owner, id).trace.some((step) => step.label.includes('重试一次')));
      assert.equal(db.workspace.usage(owner).requests.filter((r) => r.runId === id).length, 2);
    }
    db.drain(id);
  }
});

test('live and failed tasks can be followed up without waiting, even after another conversation turn', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id,
    p = db.createProject(owner, '书架');
  const id = db.admit(owner, p.id, { ...request, prompt: '做一个个人阅读书架。' }),
    work = db.activeWork(id);
  db.trace(id, 'model-1', '分批生成页面源码', 'generating');
  const live = { ...request, requestId: 'status', prompt: '什么进度了', enqueue: true };
  const snapshot = db.admit(owner, p.id, live);
  assert.equal(db.admit(owner, p.id, live), snapshot);
  assert.match(db.run(owner, snapshot).summary!, /书架.*正在生成.*分批生成/);
  assert.equal(db.pending()[0].id, id);
  db.rejected(work, 'bad', ['不支持的源文件路径 src/App.jsx']);
  db.drain(id);
  const why = db.admit(owner, p.id, { ...live, requestId: 'why', prompt: '怎么生成失败了' });
  assert.match(db.run(owner, why).summary!, /书架.*生成失败.*App\.jsx/);
  const later = JSON.parse(db.envelope(p.id, null, 'next', '基于原要求继续', [], 16000));
  assert.ok(
    later.recentConversation.some(
      (r: { user: string; assistant: string }) => r.user.includes('书架') && r.assistant.includes('App.jsx'),
    ),
  );
  const other = db.createProject(db.visitor(undefined).id, '另一个项目');
  assert.equal(db.history.lookup(other.id, '什么进度了'), null);
});
