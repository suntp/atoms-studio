import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PublicError } from '../server/config.ts';
import { Store } from '../server/store.ts';
import { diagnose } from '../server/validation.ts';
import type { Artifact } from '../shared/types.ts';

const example: Artifact = {
  title: '计数器',
  summary: '可累加',
  html: '<button id="add">加一</button>',
  css: 'button{color:teal}',
  js: "document.querySelector('#add').addEventListener('click',()=>window.atoms.state.update(s=>({...s,n:(s.n??0)+1})))",
};
const isStatus = (status: number) => (e: unknown) => e instanceof PublicError && e.status === status;
const input = {
  requestId: 'first',
  baseId: null,
  choice: 'default' as const,
  model: 'gpt-6.2-sol' as const,
  prompt: '建一个计数器',
};

test('admission, commit replay and per-version state survive a database reopen', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atoms-test-')),
    path = join(dir, 'atoms.sqlite');
  let db = new Store(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const owner = db.visitor(undefined),
    other = db.visitor(undefined),
    p = db.createProject(owner.id, '测试');
  const run = db.admit(owner.id, p.id, input);
  assert.equal(db.admit(owner.id, p.id, input), run);
  assert.throws(() => db.admit(owner.id, p.id, { ...input, prompt: 'changed' }), isStatus(409));
  assert.throws(() => db.admit(owner.id, p.id, { ...input, requestId: 'overlap' }), isStatus(409));
  const work = db.pending()[0];
  const hash = db.stage(work, example),
    v1 = db.commit(work, hash);
  assert.equal(db.commit(work, hash), v1);
  db.drain(run);
  assert.deepEqual(db.saveState(owner.id, v1, { n: 2 }, 0), { value: { n: 2 }, rev: 1 });
  assert.throws(() => db.saveState(owner.id, v1, { n: 9 }, 0), isStatus(409));
  assert.throws(() => db.version(other.id, v1), isStatus(404));
  assert.throws(() => db.saveState(other.id, v1, { n: 9 }, 1), isStatus(404));
  db.close();
  db = new Store(path);
  assert.equal(db.visitor(owner.token).id, owner.id);
  assert.deepEqual(db.version(owner.id, v1).state, { rev: 1, value: { n: 2 } });
  assert.throws(() => db.admit(owner.id, p.id, { ...input, requestId: 'stale' }), isStatus(409));
  const next = db.admit(owner.id, p.id, {
    ...input,
    requestId: 'second',
    baseId: v1,
    prompt: '加一个减号',
  });
  const change = db.pending()[0];
  assert.throws(() => db.commit(change, hash), isStatus(422));
  const v2 = db.commit(change, db.stage(change, { ...example, summary: '可修改' }));
  assert.throws(() => db.saveState(owner.id, v1, { n: 9 }, 1), isStatus(409));
  assert.deepEqual(db.version(owner.id, v2).state, { value: { n: 2 }, rev: 0 });
  db.drain(next);
  const detail = db.detail(owner.id, p.id);
  assert.equal(detail.versions.length, 2);
  assert.equal(detail.activeId, null);
  assert.equal(detail.project.currentId, v2);
  assert.deepEqual(db.projects(other.id), []);
});

test('replayed diagnostics and outbound reservations are bounded', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined),
    p = db.createProject(owner.id, 'limit');
  db.admit(owner.id, p.id, input);
  const r = db.pending()[0];
  assert.equal(db.rejected(r, 'tool-1', ['invalid']), 1);
  assert.equal(db.rejected(r, 'tool-1', ['invalid']), 1);
  assert.equal(db.rejected(r, 'tool-2', ['invalid']), 2);
  for (let i = 0; i < 8; i++) db.reserve(r, 1200);
  assert.throws(() => db.reserve(r, 1200), isStatus(429));
});

test('candidate checks accept interactive local markup and diagnose invalid code', () => {
  assert.deepEqual(diagnose(example), []);
  assert.deepEqual(
    diagnose({ ...example, html: '<dialog><form><input required><button>保存</button></form></dialog>' }),
    [],
  );
  const issues = diagnose({ ...example, html: '<video>文件</video>', js: 'let x = ;' });
  assert.ok(issues.some((s) => s.includes('video')));
  assert.ok(issues.some((s) => s.includes('语法')));
});
