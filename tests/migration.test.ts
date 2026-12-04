import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.ts';
import { defaultPreferences } from '../shared/workbench.ts';

test('a v1 database keeps its finished version, state, usage and outstanding Pi submission', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atoms-v1-')),
    path = join(dir, 'atoms.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = new DatabaseSync(path);
  legacy.exec(readFileSync(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  legacy.exec(`PRAGMA user_version=1;
 INSERT INTO visitors(id,token_hash,created_at,last_seen_at) VALUES('owner',zeroblob(32),1,1);
 INSERT INTO projects(id,visitor_id,title,agent_conversation_id,created_at,updated_at) VALUES('p','owner','旧应用',77,1,1);
 INSERT INTO runs(id,project_id,client_request_id,user_prompt,requested_choice,resolved_model,status,drained,assistant_summary,created_at) VALUES('r','p','a','你好','default','gpt-6.2-sol','succeeded',1,'已保存',1);
 INSERT INTO versions(id,project_id,run_id,version_no,source_hash,title,html,css,js,created_at) VALUES('v','p','r',1,'abc','旧应用','<p>test</p>','','1',1);
 UPDATE projects SET current_version_id='v';
 INSERT INTO preview_state VALUES('v','{"count":4}',3,1);
 INSERT INTO run_attempts(run_id,attempt_no,purpose,outcome,reserved_usd_micros,estimated_usd_micros,started_at) VALUES('r',1,'generate','ok',30,10,1);
 INSERT INTO runs(id,project_id,client_request_id,user_prompt,requested_choice,resolved_model,status,agent_submission_id,created_at) VALUES('pending','p','b','修改','default','gpt-6.2-sol','generating',22,2);`);
  const oldPrefs = defaultPreferences();
  oldPrefs.installed = ['files', 'search'];
  oldPrefs.models['gpt-6.2-sol'].context = 32000;
  legacy.prepare('UPDATE visitors SET preferences_json=? WHERE id=?').run(JSON.stringify(oldPrefs), 'owner');
  legacy.close();
  const db = new Store(path);
  try {
    assert.deepEqual(db.version('owner', 'v').state, { value: { count: 4 }, rev: 3 });
    assert.equal(db.run('owner', 'r').kind, 'app');
    const pending = db.bound(77);
    assert.equal(pending.scope, 'legacy');
    assert.equal(db.delivery(pending), null);
    const prefs = db.workspace.preferences('owner');
    assert.deepEqual(prefs.installed, ['files', 'search', 'deepReports']);
    assert.equal(prefs.models['gpt-6.2-sol'].context, 32000);
    db.workspace.savePreferences('owner', oldPrefs);
    const reopened = new Store(path);
    try {
      assert.deepEqual(reopened.workspace.preferences('owner').installed, oldPrefs.installed);
    } finally {
      reopened.close();
    }
    assert.equal(pending.submissionId, 22);
    assert.equal(db.workspace.preferences('owner').models['gpt-6.2-astra'].context, 400000);
  } finally {
    db.close();
  }
  const raw = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(raw.prepare('SELECT estimated_usd_micros AS n FROM run_attempts').get()?.n, 10);
  } finally {
    raw.close();
  }
});

test('v3 schedule ownership survives migration and manual edits stay outside bounded conversation history', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atoms-v3-')),
    file = join(dir, 'atoms.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const raw = new DatabaseSync(file);
  for (const name of ['schema', 'migrate-v2', 'migrate-v3'])
    raw.exec(readFileSync(new URL('../server/' + name + '.sql', import.meta.url), 'utf8'));
  raw.exec(`PRAGMA user_version=3;
 INSERT INTO visitors(id,token_hash,created_at,last_seen_at) VALUES('a',zeroblob(32),1,1);
 INSERT INTO projects(id,visitor_id,title,created_at,updated_at) VALUES('p','a','历史',1,1);
 INSERT INTO runs(id,project_id,client_request_id,user_prompt,requested_choice,resolved_model,assistant_summary,status,drained,created_at) VALUES('base','p','base','原需求','default','gpt-6.2-sol','已构建','succeeded',1,1);
 INSERT INTO versions(id,project_id,run_id,version_no,source_hash,title,html,css,js,requirements_json,created_at) VALUES('v','p','base',1,'legacy','历史','<h1 id="t">标题</h1>','','','["原需求"]',1);
 INSERT INTO preview_state(version_id,updated_at) VALUES('v',1);
 UPDATE projects SET current_version_id='v';
 UPDATE runs SET sources_json='[{"title":"原始资料","url":"https://example.org/report"}]' WHERE id='base';
 INSERT INTO schedules(id,project_id,prompt,model,frequency,start_at,zone,next_at,last_run) VALUES('s','p','原计划','default','daily',42,'Asia/Taipei',42,'base');`);
  raw.close();
  const db = new Store(file);
  t.after(() => db.close());
  const old = db.workspace.schedules('a')[0];
  assert.deepEqual(
    [old.target, old.projectId, old.every, old.zone, old.lastProjectId],
    ['existing', 'p', 1, 'Asia/Taipei', 'p'],
  );
  assert.deepEqual(db.workspace.schedules(db.visitor(undefined).id), []);
  const seed = new DatabaseSync(file);
  // Bare metadata fills the existing page and daily allowance in one write; no repeated agent runs.
  seed.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<63)
 INSERT INTO runs(id,project_id,client_request_id,user_prompt,requested_choice,resolved_model,assistant_summary,status,drained,manual,created_at)
 SELECT 'm'||i,'p','m'||i,'手动编辑网页','default','gpt-6.2-sol','已保存','succeeded',1,1,unixepoch()*1000 FROM n;`);
  seed.close();
  const v2 = db.editPreview('a', 'v', '64', [{ selector: '#app #t', texts: { 0: '新版' } }]);
  assert.equal(db.editPreview('a', v2, 'unchanged', [{ selector: '#app #t', texts: { 0: '新版' } }]), v2);
  assert.throws(() => db.editPreview('a', v2, '65', []), /64/);
  assert.deepEqual(
    db.memory('p', '', 1000).map((row) => ({ ...row })),
    [{ user: '原需求', assistant: '已构建' }],
  );
  const d = db.detail('a', 'p'),
    earlier = db.runHistory('a', 'p', d.olderRuns!);
  assert.equal(d.runs.length, 32);
  assert.equal(earlier.items.length, 32);
  assert.equal(new Set([...d.runs, ...earlier.items].map((r) => r.id)).size, 64);
  assert.equal(db.runHistory('a', 'p', earlier.next!).items[0].id, 'base');
  assert.equal(db.version('a', 'v').sources[0].title, '原始资料');
  assert.equal(db.version('a', v2).sources[0].title, '原始资料');
  const stored = new DatabaseSync(file, { readOnly: true });
  assert.equal(
    stored.prepare('SELECT requirements_json AS r FROM versions WHERE id=?').get(v2)?.r,
    '["原需求"]',
  );
  stored.close();
});

test('v8 eager skill profiles become name/description snapshots with the original version available on demand', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atoms-lazy-upgrade-')),
    path = join(dir, 'db.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const initial = new Store(path),
    owner = initial.visitor(undefined).id,
    p = initial.createProject(owner, '旧技能');
  const id = initial.admit(owner, p.id, {
    requestId: 'old',
    baseId: null,
    prompt: '文案',
    choice: 'default',
    model: 'gpt-6.2-sol',
  });
  initial.close();
  const raw = new DatabaseSync(path),
    doc = {
      id: 'style',
      name: '文风',
      description: '排版约定',
      instructions: '---\ndisable-model-invocation: true\n---\n当时的完整技能正文',
    };
  raw
    .prepare("UPDATE runs SET profile_json=json_set(profile_json,'$.skills',json(?)) WHERE id=?")
    .run(JSON.stringify([doc]), id);
  raw.exec(
    'DROP TABLE preview_runtimes; DROP TABLE run_source_drafts; ALTER TABLE runs DROP COLUMN task_submission_id; ALTER TABLE runs DROP COLUMN task_conversation_id; ALTER TABLE visitor_skills DROP COLUMN manual_only; DROP TABLE run_skill_snapshots; DROP TABLE skill_bodies; PRAGMA user_version=8',
  );
  raw.close();
  const db = new Store(path);
  t.after(() => db.close());
  const r = db.pending()[0],
    profile = db.policy(r);
  assert.deepEqual(profile.skills, [
    { id: 'style', name: '文风', description: '排版约定', disableModelInvocation: true },
  ]);
  assert.deepEqual(
    await db.skills.read(
      db,
      { ...r, prompt: '/skill:文风' },
      profile,
      { path: '/atoms/skills/installed/style/SKILL.md' },
      'test',
    ),
    [{ type: 'text', text: doc.instructions }],
  );
});
