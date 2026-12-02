import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { Store } from '../server/store.ts';
import { invitationMs, connectionMs } from '../server/mobile.ts';
import { PublicError } from '../server/config.ts';
const status = (code: number) => (e: unknown) => e instanceof PublicError && e.status === code;
const invite = () => ({ id: randomUUID(), secret: randomBytes(32).toString('base64url') });
test('pairing is one-use, confirmed on the owning desktop and scoped to its project and phone', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const desktop = db.visitor(undefined).id,
    phone = db.visitor(undefined).id,
    other = db.visitor(undefined).id;
  const project = db.createProject(desktop, '配对').id,
    second = db.createProject(desktop, '另一个项目').id,
    m = db.mobile,
    i = invite();
  m.issue(desktop, project, i.id, i.secret);
  assert.equal(m.issue(desktop, project, i.id, i.secret).pair?.id, i.id);
  assert.throws(() => m.issue(desktop, project, i.id, invite().secret), status(409));
  const another = invite();
  assert.throws(() => m.issue(desktop, project, another.id, another.secret), status(409));
  assert.throws(() => m.claim(desktop, i.id, i.secret), status(409));
  assert.throws(() => m.desktop(other, project), status(404));
  assert.throws(() => m.claim(other, i.id, invite().secret), status(403));
  const claimed = m.claim(phone, i.id, i.secret);
  assert.ok(claimed.phase === 'claimed' && /^\d{6}$/.test(claimed.code!));
  assert.throws(() => m.claim(other, i.id, i.secret), status(403));
  assert.throws(() => m.granted(phone, i.id), status(403));
  assert.throws(() => m.approve(desktop, second, i.id, claimed.code, 'view'), status(404));
  assert.throws(() => m.approve(desktop, project, i.id, 'incorrect', 'view'), status(409));
  m.approve(desktop, project, i.id, claimed.code, 'view');
  assert.equal(m.granted(phone, i.id).project, project);
  assert.throws(() => m.approve(desktop, project, i.id, claimed.code, 'control'), status(409));
  assert.throws(() => m.granted(other, i.id), status(403));
  assert.throws(() => m.granted(phone, i.id, true), status(403));
  assert.throws(() => db.project(phone, project), status(404));
  m.revoke(desktop, project, i.id);
  assert.throws(() => m.granted(phone, i.id), status(410));
  assert.throws(() => m.issue(desktop, project, i.id, i.secret), status(410));
  const next = invite();
  m.issue(desktop, project, next.id, next.secret);
  m.revoke(desktop, project, i.id);
  assert.equal(m.desktop(desktop, project).pair?.id, next.id);
  t.mock.method(Date, 'now', () => Date.parse('2200-01-01'));
  assert.throws(() => m.claim(phone, next.id, next.secret), status(410));
});
test('authorised version verdict survives restart and revocation, observes revision, head and expiry', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atoms-pair-')),
    path = join(dir, 'atoms.sqlite');
  let db = new Store(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const owner = db.visitor(undefined).id,
    phone = db.visitor(undefined).id,
    p = db.createProject(owner, '验收').id,
    i = invite();
  const input = {
    requestId: 'first',
    choice: 'default' as const,
    model: 'gpt-6.2-sol' as const,
    baseId: null,
    prompt: '生成计数器',
  };
  const run = db.admit(owner, p, input),
    r = db.pending()[0],
    artifact = { title: '计数', summary: '计数网页', html: '<button>加一</button>', css: '', js: '' };
  const v = db.commit(r, db.stage(r, artifact));
  db.drain(run);
  db.mobile.issue(owner, p, i.id, i.secret);
  const state = db.mobile.claim(phone, i.id, i.secret);
  assert.ok(state.phase === 'claimed');
  now += invitationMs - 100;
  db.mobile.approve(owner, p, i.id, state.code, 'control');
  const body = {
    versionId: v,
    verdict: 'changes',
    note: '标题遮挡按钮',
    width: 390,
    height: 580,
    expectedRevision: 0,
  };
  const receipt = db.mobile.record(phone, i.id, body);
  assert.equal(receipt.number, 1);
  assert.equal(receipt.width, 390);
  assert.equal(db.mobile.record(phone, i.id, body).revision, 1);
  assert.throws(() => db.mobile.record(phone, i.id, { ...body, verdict: 'pass' }), status(409));
  db.close();
  db = new Store(path);
  assert.equal(db.mobile.granted(phone, i.id, true).project, p);
  assert.deepEqual(db.mobile.desktop(owner, p).review, receipt);
  const run2 = db.admit(owner, p, { ...input, requestId: 'second', baseId: v }),
    r2 = db.pending()[0];
  db.commit(r2, db.stage(r2, { ...artifact, title: '第二版' }));
  db.drain(run2);
  assert.throws(() => db.mobile.record(phone, i.id, { ...body, expectedRevision: 0 }), status(409));
  assert.equal(db.mobile.desktop(owner, p).review, null);
  assert.deepEqual(db.mobile.desktop(owner, p, v).review, receipt);
  const secondProject = db.createProject(owner, '另一个项目');
  assert.throws(() => db.mobile.desktop(owner, secondProject.id, v), status(404));
  now += connectionMs + 1;
  assert.throws(() => db.mobile.granted(phone, i.id, true), status(410));
  assert.equal(db.mobile.desktop(owner, p).pair, null);
});
test('appearance follows system changes and retains a manual override across browser loads', () => {
  const script = readFileSync(new URL('../src/appearance-controller.js', import.meta.url), 'utf8'),
    values = new Map<string, string>();
  function open() {
    const events: Record<string, () => void> = {},
      root = { dataset: {} as { theme?: string } };
    const media = {
      matches: true,
      addEventListener: (_: string, cb: () => void) => {
        events.change = cb;
      },
    };
    const window = { matchMedia: () => media, addEventListener() {} } as {
      matchMedia: () => typeof media;
      addEventListener: () => void;
      atomsAppearance: { set: (s: string) => void; get: () => string };
    };
    runInNewContext(script, {
      window,
      document: { documentElement: root, querySelector: () => null },
      localStorage: {
        getItem: (k: string) => values.get(k),
        setItem: (k: string, v: string) => values.set(k, v),
      },
    });
    return { theme: () => root.dataset.theme, media, events, controller: window.atomsAppearance };
  }
  const a = open();
  assert.equal(a.theme(), 'dark');
  a.media.matches = false;
  a.events.change();
  assert.equal(a.theme(), 'light');
  a.controller.set('light');
  a.media.matches = true;
  a.events.change();
  assert.equal(a.theme(), 'light');
  const b = open();
  assert.equal(b.theme(), 'light');
  b.controller.set('system');
  assert.equal(b.theme(), 'dark');
});

test('a phone retry uses the admitted message even after the desktop changes its model', (t) => {
  const prior = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'local-unit-no-request';
  const db = new Store(':memory:');
  t.after(() => {
    db.close();
    if (prior === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prior;
  });
  const owner = db.visitor(undefined).id,
    p = db.createProject(owner, '补充').id;
  const message = { requestId: 'phone-follow-up', prompt: '追加', baseId: null, timeZone: 'UTC' };
  const first = db.admitProjectMessage(owner, p, message);
  assert.equal(first.fresh, true);
  db.drain(first.runId);
  db.admit(owner, p, { ...message, requestId: 'desktop', choice: 'gpt-6.2-astra', model: 'gpt-6.2-astra' });
  assert.deepEqual(db.admitProjectMessage(owner, p, message), { runId: first.runId, fresh: false });
  assert.equal(db.detail(owner, p).runs.length, 2);
});
