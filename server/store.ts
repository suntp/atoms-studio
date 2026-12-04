import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { Revisions } from './revisions.ts';
import { ReportEditions } from './report-editions.ts';
import { SkillLibrary } from './skills.ts';
import { TaskHistory } from './task-history.ts';
import { RunGuidance } from './guidance.ts';
import { MobileAccess } from './mobile.ts';
import { WorkspaceData, uploadsOf } from './workspace-data.ts';
import { countText } from './tokens.ts';
import {
  envelopeBody,
  historyBudget,
  projectContext,
  reconcileParts,
  type NextContext,
} from '../shared/context.ts';
import { draftTextTokens, emptyBodyTokens } from '../shared/tokenizer.ts';
import { routingSetups } from './routing-context.ts';
import { newDelivery, type Delivery } from './delivery.ts';
import type {
  Profile,
  Preferences,
  LinkSource,
  Question,
  Upload,
  ContextMeter,
} from '../shared/workbench.ts';
import { defaultPreferences } from '../shared/workbench.ts';
import { config, prices, PublicError, resolveModel } from './config.ts';
import { mergeSourceFiles, sourceOf, versionSource, withVisualEdits } from './source-project.ts';
import { validEdits } from '../shared/visual.ts';
import { artifactHash, stateJson } from './validation.ts';
import type {
  Artifact,
  Json,
  ModelId,
  ModelChoice,
  Project,
  ProjectDetail,
  ProjectFramework,
  Run,
  SourceFile,
  StateSnapshot,
  Trace,
  Version,
  VersionDetail,
} from '../shared/types.ts';

const projectCols =
  'id,title,model_choice AS modelChoice,current_version_id AS currentId,updated_at AS updatedAt';
const runCols = `r.id,r.project_id AS projectId,r.client_request_id AS requestId,r.base_version_id AS baseId,
 r.user_prompt AS prompt,r.resolved_model AS model,r.status,r.assistant_summary AS summary,r.error_message AS error,
 r.trace_json AS trace,r.created_at AS createdAt,r.finished_at AS finishedAt,v.id AS versionId,
 r.started_at AS startedAt,r.first_response_at AS firstResponseAt,r.waiting,r.manual,r.kind,r.report_body AS reportBody,r.live_text AS liveText,r.reasoning_summary AS reasoningSummary,r.sources_json AS sources,r.question_json AS question,r.revision,
 (SELECT json_group_array(json_extract(value,'$.name')) FROM json_each(r.uploads_json)) AS attachments`;
const versionCols = `v.id,v.version_no AS number,v.title,CASE WHEN r.manual THEN '手动编辑' ELSE COALESCE((SELECT actual_model FROM run_attempts
 WHERE run_id=r.id AND actual_model IS NOT NULL ORDER BY attempt_no DESC LIMIT 1),r.resolved_model) END AS model,
 r.assistant_summary AS summary,v.created_at AS createdAt`;
const now = Date.now;
const webCallMicros = 10_000;
// One hosted pass can report multiple lookup IDs. Release this headroom on actual settlement.
const webReserveMicros = 2 * webCallMicros;
const dayStart = () => Math.floor(now() / 86_400_000) * 86_400_000;
type RawRun = Omit<Run, 'trace' | 'question' | 'sources' | 'attachments'> & {
  trace: string;
  question: string | null;
  sources: string;
  attachments: string;
};
function fromRow(r: RawRun): Run {
  return {
    ...r,
    trace: JSON.parse(r.trace),
    question: r.question ? JSON.parse(r.question) : null,
    sources: JSON.parse(r.sources),
    attachments: JSON.parse(r.attachments),
  };
}
export type Work = {
  id: string;
  projectId: string;
  baseId: string | null;
  model: ModelId;
  prompt: string;
  conversationId: number | null;
  submissionId: number | null;
  status: Run['status'];
  startedAt: number | null;
  invalid: number;
  profile: string | null;
  manual: number;
  scope: 'legacy' | 'project' | 'task';
  deliveryJson: string | null;
};
const workCols = `r.id,r.project_id AS projectId,r.base_version_id AS baseId,r.resolved_model AS model,
 r.user_prompt AS prompt,CASE r.runtime_scope WHEN 'task' THEN r.task_conversation_id WHEN 'project' THEN (SELECT conversation_id FROM isolated_runtimes WHERE project_id=p.id) ELSE p.agent_conversation_id END AS conversationId,r.runtime_scope AS scope,r.manual,r.delivery_json AS deliveryJson,CASE WHEN r.runtime_scope='task' THEN r.task_submission_id ELSE r.agent_submission_id END AS submissionId,r.status,r.started_at AS startedAt,json_array_length(r.rejected_calls) AS invalid,r.profile_json AS profile`;
export type AgentScope = string | { runId: string };
type Input = {
  requestId: string;
  baseId: string | null;
  choice: ModelChoice;
  model: ModelId;
  prompt: string;
  enqueue?: boolean;
  followLatest?: boolean;
  uploads?: Upload[];
  outputMode?: unknown;
  timeZone?: unknown;
};
type UsageCounts = { input: number; output: number; cacheRead: number; cacheWrite: number };

export class Store {
  private db: DatabaseSync;
  readonly workspace: WorkspaceData;
  readonly mobile: MobileAccess;
  readonly revisions: Revisions;
  readonly editions: ReportEditions;
  readonly guidance: RunGuidance;
  readonly skills: SkillLibrary;
  readonly history: TaskHistory;
  private readonly cacheRates = new Map<string, number | null>();
  private readonly meterCache = new Map<
    string,
    { key: string; window: number; plan: Omit<NextContext, 'setup'> }
  >();
  readonly events = new EventEmitter();
  constructor(path?: string) {
    if (!path) mkdirSync(config.directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path ?? join(config.directory, 'atoms.sqlite'));
    this.workspace = new WorkspaceData(this.db);
    this.mobile = new MobileAccess(this.db);
    this.revisions = new Revisions(this.db);
    this.editions = new ReportEditions(this.db);
    this.guidance = new RunGuidance(this.db);
    this.skills = new SkillLibrary(this.db);
    this.history = new TaskHistory(this.db);
    this.events.setMaxListeners(0);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
    if (!this.one<{ user_version: number }>('PRAGMA user_version')?.user_version) {
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=1');
      });
    }
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 1) {
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v2.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=2');
      });
    }
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 2) {
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v3.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=3');
      });
    }
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 3) {
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v4.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=4');
      });
    }
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 4) {
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v5.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=5');
      });
    }
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 5)
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v6.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=6');
      });
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 6)
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v7.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=7');
      });
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 7)
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v8.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=8');
      });
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 8)
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v9.sql', import.meta.url), 'utf8'));
        this.workspace.market.refreshImportedMetadata();
        this.skills.migrateInvocationFlags();
        this.db.exec('PRAGMA user_version=9');
      });
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 9)
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v10.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=10');
      });
    if (this.one<{ user_version: number }>('PRAGMA user_version')!.user_version === 10)
      this.transaction(() => {
        this.db.exec(readFileSync(new URL('./migrate-v11.sql', import.meta.url), 'utf8'));
        this.db.exec('PRAGMA user_version=11');
      });
  }
  close() {
    this.db.close();
  }
  private one<T>(sql: string, ...p: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...p) as T | undefined;
  }
  private rows<T>(sql: string, ...p: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...p) as T[];
  }
  private exec(sql: string, ...p: SQLInputValue[]) {
    return this.db.prepare(sql).run(...p);
  }
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  private count(sql: string, ...p: SQLInputValue[]) {
    return this.one<{ n: number }>(sql, ...p)!.n;
  }
  visitor(token: string | undefined): { id: string; token?: string } {
    const digest = (s: string) => createHash('sha256').update(s).digest();
    if (token && /^[\w-]{43}$/.test(token)) {
      const v = this.one<{ id: string }>('SELECT id FROM visitors WHERE token_hash=?', digest(token));
      if (v) return v;
    }
    const id = randomUUID(),
      fresh = randomBytes(32).toString('base64url');
    this.exec(
      'INSERT INTO visitors(id,token_hash,created_at,last_seen_at) VALUES(?,?,?,?)',
      id,
      digest(fresh),
      now(),
      now(),
    );
    return { id, token: fresh };
  }
  projects(visitor: string) {
    return this.rows<Project>(
      `SELECT ${projectCols} FROM projects WHERE visitor_id=? ORDER BY updated_at DESC,id`,
      visitor,
    );
  }
  project(visitor: string, id: string) {
    const p = this.one<Project>(
      `SELECT ${projectCols} FROM projects WHERE visitor_id=? AND id=?`,
      visitor,
      id,
    );
    if (!p) throw new PublicError(404, '找不到这个项目。');
    return p;
  }
  createProject(visitor: string, title: string, key?: string) {
    if (key) {
      const old = this.one<{ id: string }>(
        'SELECT id FROM projects WHERE visitor_id=? AND creation_key=?',
        visitor,
        key,
      );
      if (old) return this.project(visitor, old.id);
    }
    if (this.count('SELECT COUNT(*) n FROM projects WHERE visitor_id=?', visitor) >= config.maxProjects)
      throw new PublicError(429, '此工作区的项目数量已达上限。');
    const id = randomUUID();
    this.exec(
      'INSERT INTO projects(id,visitor_id,title,created_at,updated_at,creation_key) VALUES(?,?,?,?,?,?)',
      id,
      visitor,
      title,
      now(),
      now(),
      key ?? null,
    );
    return this.project(visitor, id);
  }
  runHistory(visitor: string, id: string, before = '') {
    this.project(visitor, id);
    const condition = before
      ? ' AND (r.created_at,r.rowid)<(SELECT created_at,rowid FROM runs WHERE project_id=? AND id=?)'
      : '';
    const rows = this.rows<RawRun>(
      `SELECT ${runCols} FROM runs r LEFT JOIN versions v ON v.run_id=r.id
      WHERE r.project_id=?${condition} ORDER BY r.created_at DESC,r.rowid DESC LIMIT 33`,
      id,
      ...(before ? [id, before] : []),
    );
    const more = rows.length > 32;
    if (more) rows.pop();
    return {
      items: rows
        .map((r) => ({
          ...fromRow(r),
          guidance: this.guidance.notes(r.id),
          agent: this.revisions.agent(r.id),
        }))
        .reverse(),
      next: more ? rows.at(-1)!.id : null,
    };
  }
  versionHistory(visitor: string, id: string, before = '') {
    this.project(visitor, id);
    const condition = before
      ? ' AND v.version_no<(SELECT version_no FROM versions WHERE project_id=? AND id=?)'
      : '';
    const rows = this.rows<Version>(
      `SELECT ${versionCols} FROM versions v JOIN runs r ON r.id=v.run_id
      WHERE v.project_id=?${condition} ORDER BY v.version_no DESC LIMIT 33`,
      id,
      ...(before ? [id, before] : []),
    );
    const more = rows.length > 32;
    if (more) rows.pop();
    return { items: rows, next: more ? rows.at(-1)!.id : null };
  }
  detail(visitor: string, id: string): ProjectDetail {
    const project = this.project(visitor, id);
    const runs = this.runHistory(visitor, id),
      versions = this.versionHistory(visitor, id);
    const activeId =
      this.one<{ id: string }>('SELECT id FROM runs WHERE project_id=? AND drained=0 AND waiting=0', id)
        ?.id ?? null;
    const prefs = this.workspace.preferences(visitor);
    const model = project.modelChoice === 'default' ? prefs.defaultModel : project.modelChoice;
    return {
      project,
      versions: versions.items,
      runs: runs.items,
      olderRuns: runs.next,
      olderVersions: versions.next,
      activeId,
      nextScheduledAt:
        this.one<{ next: number | null }>(
          'SELECT min(next_at) AS next FROM schedules WHERE project_id=? AND enabled=1',
          id,
        )?.next ?? null,
      context: this.contextMeter(id, prefs, model),
    };
  }
  run(visitor: string, id: string): Run {
    const r = this.one<RawRun>(
      `SELECT ${runCols} FROM runs r JOIN projects p ON p.id=r.project_id LEFT JOIN versions v ON v.run_id=r.id WHERE p.visitor_id=? AND r.id=?`,
      visitor,
      id,
    );
    if (!r) throw new PublicError(404, '找不到这次生成。');
    return { ...fromRow(r), guidance: this.guidance.notes(r.id), agent: this.revisions.agent(r.id) };
  }
  version(visitor: string, id: string): VersionDetail {
    const v = this.one<
      Version & {
        projectKey: string;
        sourceLinks: string;
        html: string;
        css: string;
        js: string;
        source_json: string | null;
        state_json: string;
        rev: number;
      }
    >(
      `SELECT ${versionCols},p.id AS projectKey,r.sources_json AS sourceLinks,v.html,v.css,v.js,v.source_json,s.state_json,s.rev
      FROM versions v JOIN projects p ON p.id=v.project_id JOIN runs r ON r.id=v.run_id JOIN preview_state s ON s.version_id=v.id
      WHERE v.id=? AND p.visitor_id=?`,
      id,
      visitor,
    );
    if (!v) throw new PublicError(404, '找不到此版本。');
    const { html, css, js, source_json, state_json, rev, projectKey, sourceLinks, ...version } = v;
    const a = { title: v.title, summary: v.summary, html, css, js };
    return {
      version,
      sources: JSON.parse(sourceLinks),
      artifact: { ...a, source: source_json ? JSON.parse(source_json) : versionSource(a, projectKey) },
      state: { value: JSON.parse(state_json), rev },
    };
  }
  rememberPreviewRuntime(runtime: { id: string; script: string }) {
    this.exec('INSERT OR IGNORE INTO preview_runtimes (id,script) VALUES(?,?)', runtime.id, runtime.script);
  }
  renderableArtifact(artifact: Artifact): Artifact {
    const id = artifact.source?.reactRuntime;
    if (!id) return artifact;
    const runtime = this.one<{ script: string }>('SELECT script FROM preview_runtimes WHERE id=?', id);
    if (!runtime) throw new PublicError(503, '找不到该版本的 React 预览运行库。');
    return { ...artifact, js: runtime.script + '\n;\n' + artifact.js };
  }
  editPreview(owner: string, versionId: string, key: string, edits: unknown) {
    if (!validEdits(edits)) throw new PublicError(400, '无效的预览修改。');
    return this.transaction(() => {
      const old = this.version(owner, versionId);
      const p = this.one<{ id: string; currentId: string; model: ModelId }>(
        'SELECT p.id,p.current_version_id AS currentId,r.resolved_model AS model FROM versions v JOIN projects p ON p.id=v.project_id JOIN runs r ON r.id=v.run_id WHERE v.id=?',
        versionId,
      )!;
      const artifact = {
        ...old.artifact,
        summary: '手动调整预览样式或文字',
        source: withVisualEdits(sourceOf(old.artifact), edits),
      };
      const token = 'visual:' + key,
        hash = artifactHash(artifact);
      const previous = this.one<{ id: string; hash: string }>(
        'SELECT v.id,v.source_hash AS hash FROM runs r JOIN versions v ON v.run_id=r.id WHERE r.project_id=? AND r.client_request_id=?',
        p.id,
        token,
      );
      if (previous) {
        if (previous.hash !== hash) throw new PublicError(409, '编辑请求已经更改。');
        return previous.id;
      }
      if (p.currentId !== versionId) throw new PublicError(409, '已有新版本，请在当前版本重新编辑。');
      if (JSON.stringify(edits) === JSON.stringify(sourceOf(old.artifact).edits)) return versionId;
      if (
        this.count(
          'SELECT COUNT(*) n FROM runs r JOIN projects p ON p.id=r.project_id WHERE p.visitor_id=? AND r.manual=1 AND r.created_at>=?',
          owner,
          dayStart(),
        ) >= 64
      )
        throw new PublicError(429, '今日已保存 64 个手动版本，请明天继续。');
      if (this.one('SELECT 1 FROM runs WHERE project_id=? AND drained=0', p.id))
        throw new PublicError(409, '请等当前会话队列结束后保存编辑。');
      const id = randomUUID(),
        at = now();
      this.exec(
        "INSERT INTO runs(id,project_id,client_request_id,base_version_id,submitted_base,user_prompt,requested_choice,resolved_model,status,created_at,started_at,manual) VALUES(?,?,?,?,?,?,'default',?,'validating',?,?,1)",
        id,
        p.id,
        token,
        versionId,
        versionId,
        '手动编辑网页',
        p.model,
        at,
        at,
      );
      const work = this.pending().find((r) => r.id === id)!;
      const version = this.commit(work, this.stage(work, artifact));
      this.exec(
        'UPDATE runs SET sources_json=(SELECT orig.sources_json FROM versions v JOIN runs orig ON orig.id=v.run_id WHERE v.id=?) WHERE id=?',
        versionId,
        id,
      );
      this.drain(id);
      return version;
    });
  }
  saveState(visitor: string, id: string, value: Json, expectedRev: number): StateSnapshot {
    const encoded = stateJson(value);
    const changed = this.exec(
      `UPDATE preview_state SET state_json=?,rev=rev+1,updated_at=? WHERE version_id=? AND rev=?
      AND EXISTS (SELECT 1 FROM projects WHERE visitor_id=? AND current_version_id=?)`,
      encoded,
      now(),
      id,
      expectedRev,
      visitor,
      id,
    );
    if (!changed.changes) {
      const current = this.version(visitor, id);
      if (
        current.state.rev === expectedRev + 1 &&
        JSON.stringify(current.state.value) === encoded &&
        this.one('SELECT 1 FROM projects WHERE visitor_id=? AND current_version_id=?', visitor, id)
      )
        return current.state;
      throw new PublicError(409, '此版本或数据已更新。请重新载入预览后再试。');
    }
    return { value, rev: expectedRev + 1 };
  }
  admitProjectMessage(
    owner: string,
    project: string,
    input: { requestId: string; baseId: string | null; prompt: string; timeZone: unknown },
  ) {
    const p = this.project(owner, project);
    // A lost response can be retried after the desktop has changed the project's model.
    const prior = this.one<{ choice: ModelChoice; model: ModelId }>(
      'SELECT requested_choice AS choice,resolved_model AS model FROM runs WHERE project_id=? AND client_request_id=?',
      project,
      input.requestId,
    );
    const choice = prior?.choice ?? p.modelChoice,
      model = prior?.model ?? resolveModel(choice, this.workspace.preferences(owner).defaultModel);
    return {
      runId: this.admit(owner, project, { ...input, choice, model, enqueue: true, followLatest: true }),
      fresh: !prior,
    };
  }
  admit(visitor: string, projectId: string, input: Input) {
    return this.transaction(() => {
      const p = this.project(visitor, projectId);
      if (input.requestId.startsWith('visual:')) throw new PublicError(400, '无效的消息标识。');
      const uploads = uploadsOf(input.uploads),
        encoded = JSON.stringify(uploads);
      const old = this.one<{
        id: string;
        prompt: string;
        base: string | null;
        choice: string;
        uploads: string;
        deliveryMode: string | null;
      }>(
        "SELECT id,user_prompt AS prompt,submitted_base AS base,requested_choice AS choice,uploads_json AS uploads,json_extract(delivery_json,'$.mode') AS deliveryMode FROM runs WHERE project_id=? AND client_request_id=?",
        projectId,
        input.requestId,
      );
      if (old) {
        if (
          old.prompt !== input.prompt ||
          old.base !== input.baseId ||
          old.choice !== input.choice ||
          old.uploads !== encoded ||
          (old.deliveryMode ?? 'auto') !== (input.outputMode ?? 'auto')
        )
          throw new PublicError(409, '这次请求的内容已改变，请重新提交。');
        return old.id;
      }
      if (!uploads.length && input.outputMode !== 'page') {
        const snapshot = this.history.lookup(projectId, input.prompt);
        if (snapshot)
          return this.statusReply(
            projectId,
            input.requestId,
            input.baseId,
            input.choice,
            input.model,
            input.prompt,
            snapshot,
            input.outputMode,
          );
      }
      this.checkBudget(visitor, null);
      const occupied = !!this.one('SELECT 1 FROM runs WHERE project_id=? AND drained=0', projectId);
      if (p.currentId !== input.baseId && !(input.enqueue && (occupied || input.followLatest)))
        throw new PublicError(409, '项目已有更新，请先刷新。');
      if (occupied && !input.enqueue) throw new PublicError(409, '项目正在生成，请稍候。');
      if (this.count('SELECT COUNT(*) n FROM runs WHERE drained=0') >= Math.max(64, config.maxActive * 4))
        throw new PublicError(429, '工作台等候任务已满，请稍后重试。');
      const id = randomUUID(),
        at = now();
      const prefs = this.workspace.preferences(visitor),
        profile: Profile = {
          ...prefs.models[input.model],
          installed: prefs.installed,
          skills: prefs.skills,
        };
      if (uploads.length && !profile.installed.includes('documents'))
        throw new PublicError(409, '请先启用附件解析插件。');
      if (uploads.length) this.checkUploadSpace(projectId, encoded.length);
      if (!occupied)
        for (const file of uploads) if (file.text) this.workspace.write(projectId, file.name, file.text);
      this.exec(
        `INSERT INTO runs(id,project_id,client_request_id,base_version_id,user_prompt,requested_choice,resolved_model,status,created_at,trace_json,waiting,submitted_base)
        VALUES(?,?,?,?,?,?,?,'queued',?,?,?,?)`,
        id,
        projectId,
        input.requestId,
        p.currentId,
        input.prompt,
        input.choice,
        input.model,
        at,
        JSON.stringify([{ key: 'queue', label: occupied ? '已加入会话队列' : '任务已接收', at }]),
        Number(occupied),
        input.baseId,
      );
      if (prefs.skills?.length) this.skills.freeze(visitor, id);
      this.exec(
        "UPDATE runs SET kind='chat',runtime_scope='task',uploads_ready=?,profile_json=?,uploads_json=?,delivery_json=? WHERE id=?",
        Number(!occupied),
        JSON.stringify(profile),
        encoded,
        JSON.stringify(newDelivery(input.outputMode ?? 'auto', input.timeZone ?? 'UTC', at)),
        id,
      );
      this.exec('UPDATE projects SET updated_at=?,model_choice=? WHERE id=?', at, input.choice, projectId);
      return id;
    });
  }
  statusReply(
    project: string,
    key: string,
    base: string | null,
    choice: ModelChoice,
    model: ModelId,
    prompt: string,
    answer: string,
    mode?: unknown,
  ) {
    const id = randomUUID(),
      at = now();
    this.exec(
      `INSERT INTO runs(id,project_id,client_request_id,base_version_id,submitted_base,user_prompt,requested_choice,resolved_model,status,drained,kind,assistant_summary,trace_json,created_at,started_at,first_response_at,finished_at,delivery_json)
      VALUES(?,?,?,?,?,?,?,?,'succeeded',1,'chat',?,?,?,?,?,?,?)`,
      id,
      project,
      key,
      base,
      base,
      prompt,
      choice,
      model,
      answer,
      JSON.stringify([{ key: 'status-snapshot', label: '已读取本项目任务记录', at }]),
      at,
      at,
      at,
      at,
      JSON.stringify({ kind: 'reply', mode: mode ?? 'auto', questions: [] }),
    );
    this.exec('UPDATE projects SET updated_at=? WHERE id=?', at, project);
    return id;
  }
  checkUploadSpace(project: string, extra: number) {
    if (
      this.count(
        'SELECT COALESCE(SUM(length(uploads_json)),0) n FROM project_uploads WHERE project_id=?',
        project,
      ) +
        extra >
      16_000_000
    )
      throw new PublicError(413, '会话附件空间已满。');
  }
  pending() {
    return this.rows<Work>(
      `SELECT ${workCols} FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.drained=0 AND r.waiting=0 AND NOT EXISTS (
         SELECT 1 FROM schedule_runs cur JOIN schedule_runs older ON older.schedule_id=cur.schedule_id
         JOIN runs prev ON prev.id=older.run_id WHERE cur.run_id=r.id AND prev.drained=0 AND prev.rowid<r.rowid
       ) ORDER BY r.created_at,r.rowid`,
    );
  }
  activeWork(id: string): Work {
    const r = this.one<Work>(
      `SELECT ${workCols} FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.drained=0 AND r.waiting=0`,
      id,
    );
    if (!r) throw new PublicError(409, '这项任务已结束或在队列中。');
    return r;
  }
  taskConversation(runId: string, id: number) {
    this.exec(
      "UPDATE runs SET task_conversation_id=? WHERE id=? AND runtime_scope='task' AND task_conversation_id IS NULL",
      id,
      runId,
    );
  }
  bound(conversationId: number, scope?: AgentScope): Work {
    if (typeof scope === 'object') {
      const work = this.activeWork(scope.runId);
      if (work.scope !== 'task' || work.conversationId !== conversationId)
        throw new Error('Task conversation mismatch');
      return work;
    }
    const r = this.one<Work>(
      `SELECT ${workCols} FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.drained=0 AND r.waiting=0 AND ${scope ? "r.runtime_scope='project' AND p.id=? AND EXISTS(SELECT 1 FROM isolated_runtimes WHERE project_id=p.id AND conversation_id=?)" : "r.runtime_scope='legacy' AND p.agent_conversation_id=?"}`,
      ...(scope ? [scope, conversationId] : [conversationId]),
    );
    if (!r) throw new Error('No active project run');
    return r;
  }
  conversation(projectId: string, id: number, isolated = false) {
    if (isolated) {
      this.exec('INSERT OR IGNORE INTO isolated_runtimes VALUES(?,?)', projectId, id);
      return;
    }
    this.exec(
      'UPDATE projects SET agent_conversation_id=? WHERE id=? AND agent_conversation_id IS NULL',
      id,
      projectId,
    );
  }
  firstResponse(id: string) {
    this.exec(
      'UPDATE runs SET first_response_at=?,revision=revision+1 WHERE id=? AND first_response_at IS NULL',
      now(),
      id,
    );
    this.events.emit(id);
  }
  startRun(id: string) {
    this.transaction(() => {
      const row = this.one<{ project: string; started: number | null; ready: number }>(
        'SELECT project_id AS project,started_at AS started,uploads_ready AS ready FROM runs WHERE id=? AND waiting=0',
        id,
      );
      if (!row || row.started !== null) return;
      if (!row.ready)
        for (const file of this.uploads(id))
          if (file.text) this.workspace.write(row.project, file.name, file.text);
      this.exec('UPDATE runs SET started_at=?,uploads_ready=1 WHERE id=?', now(), id);
    });
  }
  submission(id: string, sub: number) {
    // Every verifier has its own Pi database; its local ID can match another run in this project.
    if (this.exec('UPDATE revision_tasks SET submission_id=? WHERE verify_id=?', sub, id).changes) return;
    this.exec(
      "UPDATE runs SET task_submission_id=CASE WHEN runtime_scope='task' THEN ? ELSE task_submission_id END, agent_submission_id=CASE WHEN runtime_scope='task' THEN agent_submission_id ELSE ? END WHERE id=?",
      sub,
      sub,
      id,
    );
  }
  trace(id: string, key: string, label: string, status?: Run['status']) {
    const row = this.one<{ json: string; status: string }>(
      'SELECT trace_json AS json,status FROM runs WHERE id=?',
      id,
    );
    if (!row || row.status === 'succeeded' || row.status === 'failed') return;
    const list = JSON.parse(row.json) as Trace[];
    if (!list.some((s) => s.key === key)) list.push({ key, label, at: now() });
    this.exec(
      'UPDATE runs SET trace_json=?,status=?,revision=revision+1 WHERE id=?',
      JSON.stringify(list.slice(-20)),
      status ?? row.status,
      id,
    );
    this.events.emit(id);
  }
  base(r: Work) {
    if (!r.baseId) return null;
    const base = this.one<{
      title: string;
      html: string;
      css: string;
      js: string;
      source_json: string | null;
      requirements_json: string;
    }>(
      'SELECT title,html,css,js,source_json,requirements_json FROM versions WHERE id=? AND project_id=?',
      r.baseId,
      r.projectId,
    );
    if (!base) throw new Error('Missing base version');
    return {
      title: base.title,
      html: base.html,
      css: base.css,
      js: base.js,
      source: base.source_json
        ? (JSON.parse(base.source_json) as import('../shared/types.ts').ProjectSource)
        : sourceOf({ ...base, summary: '' }),
      requirements: JSON.parse(base.requirements_json) as string[],
    };
  }
  delivery(r: Work): Delivery | null {
    return r.deliveryJson ? (JSON.parse(r.deliveryJson) as Delivery) : null;
  }
  framework(r: Work): ProjectFramework {
    const selected = this.delivery(r)?.framework;
    if (selected) return selected;
    const base = this.one<{ runtime: string | null }>(
      "SELECT json_extract(source_json,'$.reactRuntime') AS runtime FROM versions WHERE id=? AND project_id=?",
      r.baseId,
      r.projectId,
    );
    return base?.runtime ? 'react' : 'vanilla';
  }
  baseState(r: Work): Json {
    return JSON.parse(this.baseStateJson(r));
  }
  private baseStateJson(r: Work): string {
    return r.baseId
      ? this.one<{ state_json: string }>('SELECT state_json FROM preview_state WHERE version_id=?', r.baseId)!
          .state_json
      : '{}';
  }
  chooseDelivery(r: Work, delivery: Delivery) {
    this.guidance.requireCurrent(r.id);
    const changed = this.exec(
      "UPDATE runs SET delivery_json=? WHERE id=? AND json_extract(delivery_json,'$.kind')='pending'",
      JSON.stringify(delivery),
      r.id,
    );
    if (!changed.changes) return;
    const label = {
      pending: '',
      reply: '对话回复',
      page: '生成网页',
      report: '深度文字报告',
      report_page: '生成深度报告网页',
    }[delivery.kind];
    this.trace(r.id, 'delivery', '交付形式 · ' + label);
    delivery.questions.forEach((q, i) => this.trace(r.id, 'question-' + i, q));
  }
  hasTrace(id: string, key: string) {
    return !!this.one(
      "SELECT 1 FROM runs,json_each(runs.trace_json) t WHERE runs.id=? AND json_extract(t.value,'$.key')=?",
      id,
      key,
    );
  }
  sourceDraft(id: string): SourceFile[] {
    const row = this.one<{ files: string }>(
      'SELECT files_json AS files FROM run_source_drafts WHERE run_id=?',
      id,
    );
    return row ? JSON.parse(row.files) : [];
  }
  writeSourceDraft(r: Work, files: SourceFile[]) {
    this.guidance.requireCurrent(r.id);
    if (!files.length) throw new PublicError(400, '请提交至少一个完整文件。');
    const draft = mergeSourceFiles(this.sourceDraft(r.id), files);
    this.exec(
      'INSERT INTO run_source_drafts VALUES(?,?) ON CONFLICT(run_id) DO UPDATE SET files_json=excluded.files_json',
      r.id,
      JSON.stringify(draft),
    );
    return draft.map((f) => f.path);
  }
  buildCutoffs(id: string) {
    return this.count(
      "SELECT COUNT(*) n FROM run_attempts WHERE run_id=? AND json_extract(diagnostics_json,'$[0]')='output_limit' AND attempt_no>COALESCE((SELECT MAX(ok.attempt_no) FROM run_attempts ok WHERE ok.run_id=run_attempts.run_id AND ok.outcome='ok'),0)",
      id,
    );
  }
  hasCandidate(id: string) {
    return !!this.one('SELECT 1 FROM run_candidates WHERE run_id=?', id);
  }
  researchPasses(id: string) {
    return this.count(
      "SELECT COUNT(*) n FROM run_attempts WHERE run_id=? AND purpose='research' AND outcome='ok' AND attempt_no>=COALESCE((SELECT MAX(first_attempt) FROM run_guidance WHERE run_id=?),0)",
      id,
      id,
    );
  }
  private checkBudget(visitor: string, reservation: number | null) {
    // At admission only settled spend can exhaust a day. In-flight reservations may be released before a queued task runs.
    const amount =
      reservation === null
        ? 'a.estimated_usd_micros'
        : 'COALESCE(a.estimated_usd_micros,a.reserved_usd_micros)';
    const totals = this.one<{ guest: number; site: number }>(
      `SELECT COALESCE(SUM(CASE WHEN p.visitor_id=? THEN ${amount} ELSE 0 END),0) AS guest,
      COALESCE(SUM(${amount}),0) AS site FROM run_attempts a JOIN runs r ON r.id=a.run_id JOIN projects p ON p.id=r.project_id WHERE a.started_at>=?`,
      visitor,
      dayStart(),
    )!;
    const required = reservation ?? 1;
    if (totals.guest + required > config.visitorMicros)
      throw new PublicError(429, '访客今日剩余预算不足以预留本次模型请求，请查看「额度与用量」。');
    if (totals.site + required > config.dailyMicros)
      throw new PublicError(429, '全站今日剩余预算不足以预留本次模型请求，请查看「额度与用量」。');
  }
  reserve(
    r: Work,
    inputTokens: number,
    webEnabled = false,
    overhead = 0,
    phase?: {
      purpose: string;
      label: string;
      output: number;
      meterInput?: number;
      parts?: import('../shared/context.ts').ContextParts;
    },
  ) {
    this.transaction(() => {
      if (r.status === 'succeeded' || r.status === 'failed') throw new PublicError(409, '该次运行已结束。');
      const n = this.count('SELECT COUNT(*) n FROM run_attempts WHERE run_id=?', r.id);
      if (n >= config.maxCalls) throw new PublicError(429, '已达到本轮模型调用上限。');
      const retry =
        n > 0 &&
        !!this.one(
          'SELECT 1 FROM run_attempts WHERE run_id=? AND attempt_no=? AND diagnostics_json=\'["empty_max_messages"]\'',
          r.id,
          n,
        );
      const profile = this.policy(r);
      const output =
        phase?.output ?? Math.min(config.maxOutput, Math.max(2048, Math.floor(profile.context / 4)));
      if (inputTokens + output > profile.context)
        throw new PublicError(413, '当前输入超过所选模型的会话窗口，请缩短附件或在设置中提高上限。');
      const rate = prices(r.model),
        reserved = Math.ceil(
          Math.max(
            rate.input,
            rate.cacheWrite,
            ...(rate.tiers ?? []).filter((t) => inputTokens > t.inputTokensAbove).map((t) => t.cacheWrite),
          ) *
            (inputTokens + 128) +
            Math.max(
              rate.output,
              ...(rate.tiers ?? []).filter((t) => inputTokens > t.inputTokensAbove).map((t) => t.output),
            ) *
              output +
            (webEnabled ? webReserveMicros : 0),
        );
      const visitor = this.one<{ id: string }>(
        'SELECT visitor_id AS id FROM projects WHERE id=?',
        r.projectId,
      )!.id;
      this.checkBudget(visitor, reserved);
      this.exec(
        `INSERT INTO run_attempts(run_id,attempt_no,purpose,outcome,reserved_usd_micros,started_at,input_estimate,overhead,composition_json) VALUES(?,?,?,'started',?,?,?,?,?)`,
        r.id,
        n + 1,
        phase?.purpose ?? (retry ? 'retry' : r.invalid ? 'repair' : n ? 'continue' : 'generate'),
        reserved,
        now(),
        phase?.meterInput ?? inputTokens,
        overhead,
        phase?.parts ? JSON.stringify(phase.parts) : null,
      );
      this.trace(
        r.id,
        'model-' + (n + 1),
        retry
          ? '上次模型响应未返回正文，正在重试一次'
          : (phase?.label ?? (r.invalid ? '根据诊断修订候选' : n ? '处理工具结果' : '模型正在处理请求')),
        r.invalid ? 'repairing' : 'generating',
      );
      this.guidance.markSent(r.id, n + 1);
    });
  }
  settleAttempt(
    r: Work,
    model: string,
    usage: UsageCounts,
    error: boolean,
    responseId?: string,
    searches = 0,
    emptyMessageLimit = false,
    truncated = false,
  ) {
    this.cacheRates.delete(r.projectId);
    const base = prices(r.model),
      input = usage.input + usage.cacheRead + usage.cacheWrite;
    const p = base.tiers?.filter((t) => input > t.inputTokensAbove).at(-1) ?? base;
    const cost = Math.ceil(
      usage.input * p.input +
        usage.output * p.output +
        usage.cacheRead * p.cacheRead +
        usage.cacheWrite * p.cacheWrite +
        searches * webCallMicros,
    );
    if (!Number.isFinite(cost)) return;
    this.exec(
      `UPDATE run_attempts SET outcome=?,actual_model=?,provider_response_id=?,usage_json=?,estimated_usd_micros=?,ended_at=?,web_calls=?,
       diagnostics_json=CASE WHEN ? THEN '["output_limit"]' WHEN ? AND NOT EXISTS (SELECT 1 FROM run_attempts prior WHERE prior.run_id=run_attempts.run_id AND prior.attempt_no<run_attempts.attempt_no AND (prior.purpose<>'route' OR prior.outcome<>'ok')) AND NOT EXISTS (
         SELECT 1 FROM runs WHERE id=run_attempts.run_id AND COALESCE(live_text,'')<>''
       ) THEN '["empty_max_messages"]' ELSE diagnostics_json END
       WHERE run_id=? AND attempt_no=(SELECT MAX(attempt_no) FROM run_attempts WHERE run_id=?) AND outcome='started'`,
      truncated ? 'incomplete' : error ? 'error' : 'ok',
      model,
      responseId ?? null,
      JSON.stringify(usage),
      error && cost === 0 ? null : Math.max(0, cost),
      now(),
      searches,
      Number(truncated),
      Number(error && emptyMessageLimit && searches === 0),
      r.id,
      r.id,
    );
  }
  hasRetryableFirstAttempt(id: string) {
    return !!this.one(
      `SELECT 1 FROM run_attempts WHERE run_id=? AND diagnostics_json='["empty_max_messages"]'`,
      id,
    );
  }
  rejected(r: Work, callId: string, why: string[]) {
    this.guidance.requireCurrent(r.id);
    return this.transaction(() => {
      const row = this.one<{ calls: string }>('SELECT rejected_calls AS calls FROM runs WHERE id=?', r.id)!;
      const calls = JSON.parse(row.calls) as string[];
      const seen = calls.indexOf(callId);
      if (seen !== -1) return seen + 1;
      if (calls.length >= 2) return 2;
      calls.push(callId);
      this.exec('UPDATE runs SET rejected_calls=? WHERE id=?', JSON.stringify(calls), r.id);
      this.trace(r.id, 'invalid-' + calls.length, why[0].slice(0, 160), 'repairing');
      return calls.length;
    });
  }
  stage(r: Work, a: Artifact) {
    this.guidance.requireCurrent(r.id);
    const hash = artifactHash(a);
    this.exec('INSERT OR IGNORE INTO run_candidates VALUES(?,?,?,?)', r.id, hash, JSON.stringify(a), now());
    this.trace(r.id, 'valid', '源码检查通过', 'validating');
    return hash;
  }
  commit(r: Work, hash: string, reportBody: string | null = null) {
    return this.transaction(() => {
      const existing = this.one<{ id: string; source_hash: string }>(
        'SELECT id,source_hash FROM versions WHERE run_id=?',
        r.id,
      );
      if (existing) {
        if (existing.source_hash !== hash) throw new PublicError(409, '本轮已经提交了另一份候选。');
        return existing.id;
      }
      this.guidance.requireCurrent(r.id);
      const cand = this.one<{ artifact_json: string }>(
        'SELECT artifact_json FROM run_candidates WHERE run_id=? AND candidate_hash=?',
        r.id,
        hash,
      );
      if (!cand) throw new PublicError(422, '请先检查并使用本轮返回的候选编号。');
      const project = this.one<{ current_version_id: string | null }>(
        'SELECT current_version_id FROM projects WHERE id=?',
        r.projectId,
      )!;
      if (project.current_version_id !== r.baseId || r.status === 'failed')
        throw new PublicError(409, '项目基线已变化。');
      const a = JSON.parse(cand.artifact_json) as Artifact,
        at = now(),
        id = randomUUID();
      const number = this.count(
        'SELECT COALESCE(MAX(version_no),0)+1 n FROM versions WHERE project_id=?',
        r.projectId,
      );
      const prior = this.base(r)?.requirements ?? [];
      const requirements = r.manual ? prior : [...prior, this.guidance.text(r)].slice(-8);
      this.exec(
        `INSERT INTO versions(id,project_id,run_id,version_no,parent_version_id,source_hash,title,html,css,js,requirements_json,created_at,source_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        r.projectId,
        r.id,
        number,
        r.baseId,
        hash,
        a.title,
        a.html,
        a.css,
        a.js,
        JSON.stringify(requirements),
        at,
        JSON.stringify(versionSource(a, r.projectId)),
      );
      this.exec(
        'INSERT INTO preview_state(version_id,state_json,updated_at) VALUES(?,?,?)',
        id,
        this.baseStateJson(r),
        at,
      );
      this.exec(
        'UPDATE projects SET current_version_id=?,title=?,updated_at=? WHERE id=?',
        id,
        a.title,
        at,
        r.projectId,
      );
      this.trace(r.id, 'commit', `已保存 v${number}`);
      this.exec(
        "UPDATE runs SET kind=?,report_body=?,status='succeeded',assistant_summary=?,live_text='',finished_at=?,revision=revision+1 WHERE id=?",
        reportBody ? 'report' : 'app',
        reportBody,
        a.summary,
        at,
        r.id,
      );
      this.exec('DELETE FROM run_candidates WHERE run_id=?', r.id);
      return id;
    });
  }
  drain(id: string, reason?: string) {
    this.transaction(() => {
      const row = this.one<{ status: string }>('SELECT status FROM runs WHERE id=?', id);
      if (!row) return;
      if (row.status !== 'succeeded' && row.status !== 'failed') {
        const diagnostics = this.one<{ label: string }>(
          "SELECT json_extract(t.value,'$.label') AS label FROM runs,json_each(trace_json) t WHERE runs.id=? AND (json_extract(t.value,'$.key') LIKE 'invalid-%' OR json_extract(t.value,'$.key') LIKE 'cutoff-%') ORDER BY t.key DESC LIMIT 1",
          id,
        );
        const message =
          diagnostics?.label && !reason
            ? '本轮未能交付。' + diagnostics.label
            : (reason ?? '模型结束了本轮，但没有返回完整回复或应用。');
        this.revisions.conclude(id, 'inconclusive', message);
        this.trace(id, 'failed', message);
        this.exec(
          "UPDATE runs SET status='failed',error_message=?,finished_at=? WHERE id=?",
          message,
          now(),
          id,
        );
      }
      const finished = this.exec('UPDATE runs SET drained=1 WHERE id=? AND drained=0 AND waiting=0', id);
      if (finished.changes) {
        const next = this.one<{ id: string; project: string }>(
          'SELECT id,project_id AS project FROM runs WHERE project_id=(SELECT project_id FROM runs WHERE id=?) AND drained=0 AND waiting=1 ORDER BY created_at,rowid LIMIT 1',
          id,
        );
        if (next) {
          this.exec(
            'UPDATE runs SET waiting=0,base_version_id=(SELECT current_version_id FROM projects WHERE id=?),revision=revision+1 WHERE id=?',
            next.project,
            next.id,
          );
        }
      }
      this.exec('DELETE FROM run_candidates WHERE run_id=?', id);
      this.exec('DELETE FROM run_source_drafts WHERE run_id=?', id);
      this.events.emit(id);
    });
  }
  policy(r: Work): Profile {
    return r.profile
      ? JSON.parse(r.profile)
      : { ...defaultPreferences().models[r.model], installed: defaultPreferences().installed };
  }
  searched(id: string) {
    return !!this.one(
      'SELECT 1 FROM run_attempts WHERE run_id=? AND web_calls>0 AND attempt_no>=COALESCE((SELECT MAX(first_attempt) FROM run_guidance WHERE run_id=?),0) LIMIT 1',
      id,
      id,
    );
  }
  savedLive(id: string) {
    const row = this.one<{ s: string; links: string }>(
      'SELECT reasoning_summary AS s,sources_json AS links FROM runs WHERE id=?',
      id,
    );
    return { summary: row?.s ?? '', sources: JSON.parse(row?.links ?? '[]') as LinkSource[] };
  }
  documentNames(project: string) {
    return this.rows<{ name: string }>(
      "SELECT DISTINCT json_extract(f.value,'$.name') AS name FROM project_uploads r,json_each(r.uploads_json) f WHERE project_id=? AND r.waiting=0 LIMIT 100",
      project,
    ).map((x) => x.name);
  }
  document(project: string, name: string): Upload {
    const row = this.one<{ file: string }>(
      "SELECT f.value AS file FROM project_uploads r,json_each(r.uploads_json) f WHERE project_id=? AND r.waiting=0 AND json_extract(f.value,'$.name')=? ORDER BY r.at DESC,r.seq DESC LIMIT 1",
      project,
      name,
    );
    if (!row) throw new PublicError(404, '找不到附件。');
    return JSON.parse(row.file);
  }
  uploads(id: string): Upload[] {
    return this.rows<{ v: string }>(
      'SELECT uploads_json AS v FROM project_uploads WHERE run_id=? ORDER BY seq',
      id,
    ).flatMap((row) => JSON.parse(row.v) as Upload[]);
  }
  originalUploads(id: string): Upload[] {
    return JSON.parse(this.one<{ v: string }>('SELECT uploads_json AS v FROM runs WHERE id=?', id)!.v);
  }
  private *retainedHistory(project: string, exclude: string, limit: number) {
    let remaining = limit;
    for (let row of this.history.recent(project, exclude)) {
      if (remaining <= 0) break;
      let tokens = countText(JSON.stringify(row));
      if (tokens > remaining) {
        // Keep the request and both ends of a large reply, leaving room for earlier turns.
        const excerpt = (value: string, n: number) =>
          value.length <= n
            ? value
            : value.slice(0, Math.ceil(n * 0.65)) + '…〔历史节选〕…' + value.slice(-Math.floor(n * 0.35));
        const original = row;
        for (let size = 600; size >= 36; size = Math.floor(size / 2)) {
          row = { user: excerpt(original.user, size), assistant: excerpt(original.assistant, size) };
          tokens = countText(JSON.stringify(row));
          if (tokens <= Math.max(48, remaining / 2)) break;
        }
        if (tokens > remaining) continue;
      }
      remaining -= tokens;
      yield { row, tokens };
    }
  }
  memory(project: string, exclude: string, limit: number) {
    return Array.from(this.retainedHistory(project, exclude, limit), (item) => item.row).reverse();
  }
  private envelopeBase(project: string, baseId: string | null) {
    const base = baseId
      ? this.one<{ title: string; requirements_json: string }>(
          'SELECT title,requirements_json FROM versions WHERE project_id=? AND id=?',
          project,
          baseId,
        )
      : null;
    return base
      ? { title: base.title, requirements: (JSON.parse(base.requirements_json) as string[]).slice(-4) }
      : null;
  }
  envelope(
    project: string,
    baseId: string | null,
    exclude: string,
    request: string,
    files: Upload[],
    max: number,
  ) {
    const body = envelopeBody(
      this.envelopeBase(project, baseId),
      request,
      files.map((f) => ({ name: f.name, text: f.text })),
    );
    const available = historyBudget(
      max,
      countText(JSON.stringify(body)),
      files.filter((f) => f.image).length,
    );
    return JSON.stringify({ ...body, recentConversation: this.memory(project, exclude, available) });
  }
  private nextProjectContext(project: string, window: number): Omit<NextContext, 'setup'> {
    const head = this.one<{ base: string | null; completed: string | null }>(
      "SELECT current_version_id AS base,(SELECT id FROM runs WHERE project_id=p.id AND status IN ('succeeded','failed','interrupted') ORDER BY created_at DESC,rowid DESC LIMIT 1) AS completed FROM projects p WHERE p.id=?",
      project,
    );
    const base = head?.base ?? null,
      key = JSON.stringify([base, head?.completed]);
    const cached = this.meterCache.get(project);
    if (cached?.key === key && cached.window === window) return cached.plan;
    const size = countText(JSON.stringify(envelopeBody(this.envelopeBase(project, base), '', [])));
    const recentTurns: number[] = [];
    const budget = historyBudget(window, size, 0);
    for (const item of this.retainedHistory(project, '', budget)) recentTurns.push(item.tokens);
    const plan = { project: Math.max(0, size - emptyBodyTokens), emptyBodyTokens: size, recentTurns };
    if (this.meterCache.size >= 128) this.meterCache.delete(this.meterCache.keys().next().value!);
    this.meterCache.set(project, { key, window, plan });
    return plan;
  }
  private cacheRate(project: string | null) {
    if (!project) return null;
    if (this.cacheRates.has(project)) return this.cacheRates.get(project)!;
    const row = this.one<{ rate: number | null }>(
      `SELECT 1.0*SUM(COALESCE(json_extract(a.usage_json,'$.cacheRead'),0))/
        NULLIF(SUM(COALESCE(json_extract(a.usage_json,'$.input'),0)+COALESCE(json_extract(a.usage_json,'$.cacheRead'),0)+COALESCE(json_extract(a.usage_json,'$.cacheWrite'),0)),0) AS rate
        FROM run_attempts a JOIN runs r ON r.id=a.run_id WHERE r.project_id=? AND a.usage_json IS NOT NULL`,
      project,
    )!;
    if (this.cacheRates.size >= 128) this.cacheRates.delete(this.cacheRates.keys().next().value!);
    this.cacheRates.set(project, row.rate);
    return row.rate;
  }
  contextMeter(project: string | null, prefs: Preferences, model: ModelId): ContextMeter {
    const max = prefs.models[model].context;
    const latest = project
      ? this.one<{
          id: string;
          usage: string | null;
          estimate: number | null;
          composition: string | null;
          kind: string | null;
          drained: number;
          purpose: string | null;
          profile: string | null;
          model: ModelId;
        }>(
          `SELECT r.id,a.usage_json AS usage,a.input_estimate AS estimate,a.composition_json AS composition,json_extract(r.delivery_json,'$.kind') AS kind,r.drained,a.purpose,r.profile_json AS profile,r.resolved_model AS model
       FROM runs r LEFT JOIN run_attempts a ON a.run_id=r.id AND a.attempt_no=(SELECT MAX(x.attempt_no) FROM run_attempts x WHERE x.run_id=r.id)
       WHERE r.project_id=? AND r.waiting=0 ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1`,
          project,
        )
      : undefined;
    const measured =
      latest?.usage ??
      (latest &&
        this.one<{ usage: string }>(
          `SELECT a.usage_json AS usage FROM run_attempts a JOIN runs r ON r.id=a.run_id
       WHERE r.project_id=? AND a.usage_json IS NOT NULL ORDER BY r.created_at DESC,r.rowid DESC,a.attempt_no DESC LIMIT 1`,
          project,
        )?.usage);
    const u: UsageCounts | null = measured ? JSON.parse(measured) : null;
    const actual = {
      cacheRate: this.cacheRate(project),
      lastInput: u ? u.input + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) : null,
      lastOutput: u?.output ?? null,
      cached: u?.cacheRead ?? 0,
    };
    if (latest && !latest.drained && project) {
      const frozen: Profile = latest.profile
        ? JSON.parse(latest.profile)
        : { ...prefs.models[latest.model], installed: prefs.installed, skills: prefs.skills };
      if (latest.estimate === null) {
        if (latest.kind !== 'pending' || this.revisions.ticket(latest.id))
          return {
            ...actual,
            stage: 'queued',
            max: frozen.context,
            used: 0,
            estimated: true,
            awaitingMeasurement: true,
          };
        const prompt = this.one<{ prompt: string }>(
          'SELECT user_prompt AS prompt FROM runs WHERE id=?',
          latest.id,
        )!.prompt;
        const files = this.uploads(latest.id),
          plan = {
            setup: routingSetups(this, frozen.installed, frozen.skills),
            ...this.nextProjectContext(project, frozen.context),
          };
        const projected = projectContext(plan, latest.model, frozen.context, {
          text: draftTextTokens(
            this.guidance.text({ id: latest.id, prompt }),
            files.map((f) => ({ name: f.name, text: f.text })),
          ),
          images: files.filter((f) => f.image).length,
        });
        return {
          ...actual,
          stage: 'queued',
          max: frozen.context,
          used: projected.used,
          parts: projected.parts,
          estimated: true,
        };
      }
      return {
        ...actual,
        stage: latest.purpose ?? 'continue',
        parts: latest.composition
          ? reconcileParts(
              JSON.parse(latest.composition),
              latest.usage ? actual.lastInput : null,
              latest.usage ? (actual.lastOutput ?? 0) : 0,
            )
          : undefined,
        max: frozen.context,
        used: latest.usage ? actual.lastInput! + (actual.lastOutput ?? 0) : latest.estimate,
        estimated: !latest.usage,
      };
    }
    const next = {
      setup: routingSetups(this, prefs.installed, prefs.skills),
      ...(project
        ? this.nextProjectContext(project, Math.max(...Object.values(prefs.models).map((m) => m.context)))
        : { project: 0, emptyBodyTokens, recentTurns: [] }),
    };
    return { ...actual, next, max, used: projectContext(next, model, max).used, estimated: true };
  }
  live(id: string, answer: string, summary: string, sources: LinkSource[]) {
    const result = this.exec(
      "UPDATE runs SET live_text=?,reasoning_summary=?,sources_json=?,first_response_at=CASE WHEN ? THEN COALESCE(first_response_at,?) ELSE first_response_at END,revision=revision+1 WHERE id=? AND status NOT IN ('failed','succeeded')",
      answer.slice(-64000),
      summary.slice(-18000),
      JSON.stringify(sources.slice(0, 24)),
      Number(!!(answer || summary)),
      now(),
      id,
    );
    if (result.changes) this.events.emit(id);
  }
  answer(r: Work, text: string, question?: Question, report = false) {
    this.guidance.requireCurrent(r.id);
    if (!text.trim()) return;
    const changed = this.exec(
      "UPDATE runs SET kind=?,status='succeeded',assistant_summary=?,live_text='',question_json=?,finished_at=?,revision=revision+1 WHERE id=? AND status NOT IN ('succeeded','failed')",
      question ? 'clarify' : report ? 'report' : 'chat',
      text.slice(0, 96000),
      question ? JSON.stringify(question) : null,
      now(),
      r.id,
    );
    if (changed.changes) this.events.emit(r.id);
  }
}
