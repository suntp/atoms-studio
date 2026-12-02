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
  legacy
    .prepare('UPDATE visitors SET preferences_json=? WHERE id=?')
    .run(JSON.stringify(oldPrefs), 'owner');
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
