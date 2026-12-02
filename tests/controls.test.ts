import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../server/store.ts';
import { routingChoice } from '../server/tool-catalog.ts';
import { config } from '../server/config.ts';
import { prepareRequest } from '../server/agent-request.ts';
import { catalogEntries, remoteDocs } from '../server/market.ts';
const request = {
  requestId: 'first',
  baseId: null,
  prompt: '建立书单，不用联网',
  model: 'gpt-6.2-sol' as const,
  choice: 'default' as const,
};
test('the seventeenth task can run; visitor and site reservations are reported and enforced independently', (t) => {
  const db = new Store(':memory:'),
    owner = db.visitor(undefined).id,
    p = db.createProject(owner, '预算').id;
  const site = config.dailyMicros,
    guest = config.visitorMicros;
  t.after(() => {
    config.dailyMicros = site;
    config.visitorMicros = guest;
    db.close();
  });
  for (let n = 0; n < 17; n++) {
    db.admit(owner, p, { ...request, requestId: String(n) });
    const r = db.pending()[0];
    db.answer(r, 'ok');
    db.drain(r.id);
  }
  db.admit(owner, p, request);
  const r = db.pending()[0],
    phase = { purpose: 'route', label: 'request', output: 1 };
  db.reserve(r, 20, false, 0, phase);
  const hold = db.workspace.usage(owner);
  assert.ok(hold.visitorRemaining < guest);
  assert.equal(hold.siteLimit, site);
  db.settleAttempt(r, r.model, { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 }, false);
  const usage = db.workspace.usage(owner),
    spent = usage.days[0].cost;
  assert.equal(usage.remaining, Math.min(guest - spent, site - spent));
  config.visitorMicros = spent;
  assert.throws(() => db.admit(owner, p, { ...request, requestId: 'exhausted', enqueue: true }), /访客今日/);
  assert.throws(() => db.reserve(r, 20, false, 0, phase), /访客今日/);
  config.visitorMicros = guest;
  config.dailyMicros = spent;
  assert.throws(() => db.reserve(r, 20, false, 0, phase), /全站今日/);
});
test('immediate input revises the active request and invalidates a stale result while FIFO work stays separate', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id,
    other = db.visitor(undefined).id,
    p = db.createProject(owner, '追加').id;
  db.admit(owner, p, request);
  const work = () => db.pending()[0],
    r = work(),
    tools = ['chooseDeliverable', 'checkApp', 'commitApp'].map((name) => ({ type: 'function', name }));
  const next = () => prepareRequest(db, work(), { input: [], tools }).body;
  next();
  db.chooseDelivery(r, { ...db.delivery(r)!, kind: 'page' });
  const art = { title: '旧版', summary: '旧', html: '<h1>旧</h1>', css: '', js: '' },
    hash = db.stage(r, art);
  const queued = db.admit(owner, p, { ...request, requestId: 'queued', enqueue: true });
  const accept = (user = owner, txt = '改为新版，并联网搜索') =>
    db.guidance.accept(db, user, p, r.id, 'amend', txt, [{ name: 'brief.txt', text: '配色使用蓝色。' }]);
  assert.throws(() => accept(other));
  assert.equal(accept().fresh, true);
  assert.equal(accept().fresh, false);
  assert.throws(() => accept(owner, '另一条'), /已改变/);
  assert.throws(() => db.commit(r, hash), /guidance/);
  assert.throws(() => db.answer(r, '已完成旧版'), /guidance/);
  assert.equal(db.guidance.search(r, true), 'required');
  assert.equal(db.document(p, 'brief.txt').text, '配色使用蓝色。');
  assert.equal(db.run(owner, r.id).guidance?.[0].attempt, null);
  const payload = next();
  assert.deepEqual(payload.tool_choice, routingChoice(true));
  assert.match(JSON.stringify((payload.input as unknown[]).at(-1)), /改为新版/);
  assert.match(JSON.stringify(payload.input), /配色使用蓝色/);
  assert.equal(db.run(owner, r.id).guidance?.[0].attempt, 2);
  assert.equal(db.hasCandidate(r.id), false);
  db.answer(r, '已按补充完成');
  db.drain(r.id);
  assert.equal(accept().fresh, false);
  assert.equal(work().id, queued);
  assert.match(db.memory(p, queued, 1000)[0].user, /改为新版/);
  assert.throws(() => db.guidance.accept(db, owner, p, r.id, 'late', '过期消息'), /已结束/);
});
test('Grok catalogs resolve local and pinned remote skills and distinguish a missing manifest from connectivity errors', async (t) => {
  const base = 'https://raw.githubusercontent.com/sample/grok/HEAD/',
    sha = 'a'.repeat(40);
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (target: string) => {
    urls.push(String(target));
    if (target.endsWith('throttled/HEAD/.claude-plugin/marketplace.json'))
      return new Response('', { status: 429 });
    if (target === base + '.grok-plugin/marketplace.json')
      return Response.json({
        plugins: [
          { name: 'local', source: { type: 'local', path: './plugins/local' } },
          { name: 'remote', source: { source: 'url', url: 'https://github.com/vendor/folder.git', sha } },
          { name: 'mcp-server', source: { type: 'local', path: './external_plugins/mcp-server' } },
        ],
      });
    if (target === base + '.grok-plugin/plugin-index.json')
      return Response.json({
        plugins: {
          local: { components: { skills: [{ name: 'notes' }] } },
          remote: { sha, components: { skills: [{ name: 'writer' }] } },
          'mcp-server': { components: { mcpServers: [{ name: 'server' }] } },
        },
      });
    if (
      target === base + 'plugins/local/skills/notes/SKILL.md' ||
      target === 'https://raw.githubusercontent.com/vendor/folder/' + sha + '/skills/writer/SKILL.md'
    )
      return new Response('User-facing skill text.');
    return new Response('', { status: 404 });
  });
  assert.equal((await catalogEntries('sample/grok')).length, 3);
  assert.equal((await remoteDocs('sample/grok', 'local'))[0].name, 'notes');
  assert.equal((await remoteDocs('sample/grok', 'remote'))[0].name, 'writer');
  await assert.rejects(remoteDocs('sample/grok', 'mcp-server'), /没有可导入/);
  await assert.rejects(catalogEntries('sample/throttled'), /限流/);
  assert.ok(!urls.some((x) => x.includes('throttled/HEAD/.grok-plugin')));
});
