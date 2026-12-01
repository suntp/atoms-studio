import type { DatabaseSync } from 'node:sqlite';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { CronExpressionParser } from 'cron-parser';
import { config, PublicError } from './config.ts';
import { defaultPreferences, efforts, maxWindow, modelIds, plugins } from '../shared/workbench.ts';
import type {
  DailyUsage,
  FileItem,
  ModelPolicy,
  Preferences,
  Schedule,
  ScheduleSpec,
  UiAudit,
  Upload,
  UsageReport,
  UsageRow,
} from '../shared/workbench.ts';
import type { ModelId } from '../shared/types.ts';

const fail = (s: string) => {
  throw new PublicError(400, s);
};
export function cleanPrefs(value: unknown): Preferences {
  const v = value as Preferences;
  if (
    !v ||
    !modelIds.includes(v.defaultModel) ||
    !Array.isArray(v.installed) ||
    v.installed.some((k) => !plugins.some((p) => p.id === k))
  )
    return fail('设置中包含未知模型或插件。');
  const normalized = defaultPreferences();
  for (const model of modelIds) {
    const p = v.models?.[model];
    if (
      !p ||
      !Number.isSafeInteger(p.context) ||
      p.context < 8192 ||
      p.context > maxWindow ||
      !efforts.includes(p.effort)
    )
      return fail('上下文须在 8,192 至 1,050,000 tokens 之间，且须选择有效的思考强度。');
    normalized.models[model] = { context: p.context, effort: p.effort };
  }
  return { ...normalized, defaultModel: v.defaultModel, installed: [...new Set(v.installed)] };
}
export function filePath(input: unknown): string {
  if (typeof input !== 'string') return fail('文件路径无效。');
  const name = input
    .normalize('NFC')
    .replace(/^\/workspace\//, '')
    .replace(/^\.\//, '');
  if (
    name.length > 160 ||
    !name ||
    name
      .split('/')
      .some(
        (s) => !s || s === '.' || s === '..' || s.startsWith('.') || !/^[-\p{L}\p{N}_ .()]+$/u.test(s),
      )
  )
    return fail('文件名须是项目内的相对路径。');
  return name;
}
export function uploadsOf(value: unknown): Upload[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 4) return fail('每次最多上传四个附件。');
  const out: Upload[] = value.map((v: Upload) => {
    const name = filePath(v?.name);
    if (typeof v.text !== 'string' || Buffer.byteLength(v.text) > 96_000)
      return fail('每个附件的提取文本最多 96 KB。');
    if (v.image) {
      const { mime, data } = v.image;
      if (
        !['image/png', 'image/jpeg', 'image/webp'].includes(mime) ||
        typeof data !== 'string' ||
        data.length > 1_400_000 ||
        !data.length ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
      )
        return fail('图片格式或大小不受支持。');
      const b = Buffer.from(data.slice(0, 32), 'base64');
      if (!(
        (mime === 'image/jpeg' && b[0] === 255 && b[1] === 216) ||
        (mime === 'image/png' && b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ||
        (mime === 'image/webp' &&
          b.toString('ascii', 0, 4) === 'RIFF' &&
          b.toString('ascii', 8, 12) === 'WEBP')
      ))
        return fail('图片内容与格式不一致。');
      return { name, text: v.text, image: { mime, data } };
    }
    return { name, text: v.text };
  });
  if (new Set(out.map((x) => x.name)).size !== out.length) return fail('附件名称重复。');
  return out;
}
export function nextOccurrence(s: ScheduleSpec, after: number) {
  if (s.frequency === 'once') return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: s.zone,
    hourCycle: 'h23',
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(s.start);
  const get = (key: string) => parts.find((p) => p.type === key)!.value;
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  const expression = `${Number(get('minute'))} ${s.frequency === 'hourly' ? '*' : Number(get('hour'))} * * ${s.frequency === 'weekly' ? day : '*'}`;
  return CronExpressionParser.parse(expression, { tz: s.zone, currentDate: new Date(after) })
    .next()
    .getTime();
}
const scheduleCols = `s.id,s.project_id AS projectId,p.title AS projectTitle,s.prompt,s.model,s.frequency,s.start_at AS start,s.zone,s.enabled,s.next_at AS nextAt,s.last_at AS lastAt,s.last_run AS lastRun,s.error`;
export class WorkspaceData {
  constructor(private db: DatabaseSync) {}
  preferences(owner: string): Preferences {
    const row = this.db.prepare('SELECT preferences_json AS prefs FROM visitors WHERE id=?').get(owner);
    if (!row) throw new PublicError(404, '访客不存在。');
    const v = JSON.parse(String(row.prefs));
    return v.models ? cleanPrefs(v) : defaultPreferences();
  }
  savePreferences(owner: string, v: unknown) {
    const prefs = cleanPrefs(v);
    this.db
      .prepare('UPDATE visitors SET preferences_json=? WHERE id=?')
      .run(JSON.stringify(prefs), owner);
    return prefs;
  }
  files(project: string): FileItem[] {
    return this.db
      .prepare(
        'SELECT path,length(CAST(content AS blob)) AS size,updated_at AS updatedAt FROM project_files WHERE project_id=? ORDER BY path',
      )
      .all(project) as unknown as FileItem[];
  }
  read(project: string, path: string) {
    const row = this.db
      .prepare('SELECT content FROM project_files WHERE project_id=? AND path=?')
      .get(project, filePath(path));
    if (!row) throw new PublicError(404, '找不到项目文件。');
    return String(row.content);
  }
  write(project: string, path: string, content: string) {
    path = filePath(path);
    if (typeof content !== 'string' || Buffer.byteLength(content) > 96_000)
      throw new PublicError(413, '单个文本文件最多 96 KB。');
    const others = this.files(project).filter((x) => x.path !== path);
    if (
      others.length >= 100 ||
      others.reduce((n, x) => n + x.size, Buffer.byteLength(content)) > 768_000
    )
      throw new PublicError(413, '项目文件空间已满。');
    this.db
      .prepare(
        'INSERT INTO project_files VALUES(?,?,?,?) ON CONFLICT(project_id,path) DO UPDATE SET content=excluded.content,updated_at=excluded.updated_at',
      )
      .run(project, path, content, Date.now());
    return { path, bytes: Buffer.byteLength(content) };
  }
  receipt<T>(id: string, key: string, fn: () => T): T {
    const row = this.db
      .prepare('SELECT result FROM tool_receipts WHERE run_id=? AND call_id=?')
      .get(id, key);
    if (row) return JSON.parse(String(row.result)) as T;
    const result = fn();
    this.db.prepare('INSERT INTO tool_receipts VALUES(?,?,?)').run(id, key, JSON.stringify(result));
    return result;
  }
  getAudit(id: string | null) {
    if (!id) return null;
    const row = this.db.prepare('SELECT report FROM ui_audits WHERE version_id=?').get(id);
    return row ? (JSON.parse(String(row.report)) as UiAudit) : null;
  }
  audit(id: string, input: UiAudit) {
    for (const k of ['width', 'height', 'controls', 'unlabelled', 'elements'] as const)
      if (!Number.isSafeInteger(input?.[k]) || input[k] < 0 || input[k] > 2_000_000)
        return fail('渲染测量无效。');
    if (typeof input.overflow !== 'boolean') return fail('渲染测量无效。');
    const { width, height, controls, unlabelled, elements, overflow } = input,
      report = { width, height, controls, unlabelled, elements, overflow, measuredAt: Date.now() };
    this.db.prepare('INSERT OR REPLACE INTO ui_audits VALUES(?,?)').run(id, JSON.stringify(report));
    return report;
  }
  limits(model: ModelId, tokens: number | null, requests: number | null) {
    if (tokens === null && requests === null) return;
    this.db
      .prepare('INSERT OR REPLACE INTO model_limits VALUES(?,?,?,?)')
      .run(model, tokens, requests, Date.now());
  }
  usage(owner: string): UsageReport {
    const today = new Date().toISOString().slice(0, 10),
      since = Date.parse(today + 'T00:00:00Z') - 29 * 86400_000;
    const rows = this.db
      .prepare(
        `SELECT a.run_id AS runId,p.title AS projectTitle,a.attempt_no AS number, r.resolved_model AS model,a.started_at AS startedAt,json_extract(r.profile_json,'$.context') AS contextLimit,
     COALESCE(json_extract(a.usage_json,'$.input'),0) AS input,COALESCE(json_extract(a.usage_json,'$.output'),0) AS output,
     COALESCE(json_extract(a.usage_json,'$.cacheRead'),0) AS cached,COALESCE(json_extract(a.usage_json,'$.cacheWrite'),0) AS cacheWrites,
     a.estimated_usd_micros AS cost,a.reserved_usd_micros AS reserved,a.web_calls AS searches,a.outcome FROM run_attempts a
     JOIN runs r ON r.id=a.run_id JOIN projects p ON p.id=r.project_id WHERE p.visitor_id=? AND a.started_at>=? ORDER BY a.started_at DESC,a.attempt_no DESC`,
      )
      .all(owner, since) as unknown as UsageRow[];
    const days = new Map<string, DailyUsage>(),
      models = modelIds.map((model) => {
        const limit = this.db
          .prepare('SELECT tokens,requests,observed_at AS at FROM model_limits WHERE model=?')
          .get(model) as { tokens: number | null; requests: number | null; at: number } | undefined;
        return {
          model,
          input: 0,
          output: 0,
          cached: 0,
          cost: 0,
          providerTokens: limit?.tokens ?? null,
          providerRequests: limit?.requests ?? null,
          observedAt: limit?.at ?? null,
        };
      });
    for (const r of rows) {
      const day = new Date(r.startedAt).toISOString().slice(0, 10),
        d = days.get(day) ?? {
          day,
          input: 0,
          output: 0,
          cached: 0,
          cacheWrites: 0,
          cost: 0,
          reserved: 0,
          requests: 0,
          searches: 0,
        };
      const input = r.input + r.cached + r.cacheWrites;
      d.input += input;
      d.output += r.output;
      d.cached += r.cached;
      d.cacheWrites += r.cacheWrites;
      d.cost += r.cost ?? 0;
      d.reserved += r.cost === null ? r.reserved : 0;
      d.requests++;
      d.searches += r.searches;
      days.set(day, d);
      if (day === today) {
        const m = models.find((m) => m.model === r.model)!;
        m.input += input;
        m.output += r.output;
        m.cached += r.cached;
        m.cost += r.cost ?? 0;
      }
    }
    const daily = days.get(today),
      total = this.db
        .prepare(
          'SELECT COALESCE(SUM(COALESCE(estimated_usd_micros,reserved_usd_micros)),0) AS n FROM run_attempts WHERE started_at>=?',
        )
        .get(Date.parse(today + 'T00:00:00Z'));
    return {
      today,
      limit: config.visitorMicros,
      remaining: Math.max(
        0,
        Math.min(
          config.visitorMicros - (daily?.cost ?? 0) - (daily?.reserved ?? 0),
          config.dailyMicros - Number(total?.n ?? 0),
        ),
      ),
      days: [...days.values()],
      requests: rows,
      models,
    };
  }
  schedules(owner: string): Schedule[] {
    return this.db
      .prepare(
        `SELECT ${scheduleCols} FROM schedules s JOIN projects p ON p.id=s.project_id WHERE p.visitor_id=? ORDER BY s.start_at DESC`,
      )
      .all(owner)
      .map((x) => ({ ...x, enabled: !!x.enabled })) as unknown as Schedule[];
  }
  schedule(owner: string, v: ScheduleSpec, key?: string) {
    if (!this.db.prepare('SELECT id FROM projects WHERE id=? AND visitor_id=?').get(v.projectId, owner))
      throw new PublicError(404, '找不到项目。');
    const id = key
      ? createHash('sha256')
          .update(JSON.stringify([owner, v.projectId, key]))
          .digest('hex')
      : randomUUID();
    if (key) {
      const existing = this.schedules(owner).find((s) => s.id === id);
      if (existing) {
        if (
          existing.prompt !== v.prompt.trim() ||
          existing.model !== v.model ||
          existing.frequency !== v.frequency ||
          existing.start !== v.start ||
          existing.zone !== v.zone
        )
          throw new PublicError(409, '这次定时请求的内容已改变。');
        return id;
      }
    }
    if (
      !v.prompt?.trim() ||
      v.prompt.length > 3000 ||
      !(v.model === 'default' || config.models.includes(v.model)) ||
      !['once', 'hourly', 'daily', 'weekly'].includes(v.frequency) ||
      typeof v.zone !== 'string' ||
      !v.zone ||
      v.zone.length > 80 ||
      !Number.isSafeInteger(v.start) ||
      v.start < Date.now() - 5000 ||
      v.start > Date.now() + 366 * 86400000
    )
      return fail('请填写有效需求，并选择未来一年内的开始时间。');
    try {
      new Intl.DateTimeFormat('en', { timeZone: v.zone }).format(v.start);
    } catch {
      return fail('无效的时区。');
    }
    if (this.schedules(owner).length >= 12) throw new PublicError(429, '最多可保存 12 个定时任务。');
    this.db
      .prepare(
        'INSERT INTO schedules(id,project_id,prompt,model,frequency,start_at,zone,next_at) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(id, v.projectId, v.prompt.trim(), v.model, v.frequency, v.start, v.zone, v.start);
    return id;
  }
  changeSchedule(owner: string, id: string, action: 'pause' | 'resume' | 'delete') {
    const s = this.schedules(owner).find((x) => x.id === id);
    if (!s && action === 'delete') return;
    if (!s) throw new PublicError(404, '找不到定时任务。');
    if (action === 'resume' && s.enabled) return;
    if (action === 'delete') {
      this.db.prepare('DELETE FROM schedules WHERE id=?').run(id);
      return;
    }
    if (action === 'pause') {
      this.db.prepare('UPDATE schedules SET enabled=0 WHERE id=?').run(id);
      return;
    }
    const next = s.start > Date.now() ? s.start : nextOccurrence(s, Date.now());
    if (next === null) return fail('单次任务已过期，请设置新的时间。');
    this.db.prepare('UPDATE schedules SET enabled=1,next_at=?,error=NULL WHERE id=?').run(next, id);
  }
  due(now: number) {
    return this.db
      .prepare(
        `SELECT ${scheduleCols},p.visitor_id AS owner FROM schedules s JOIN projects p ON p.id=s.project_id WHERE s.enabled=1 AND s.next_at<=? ORDER BY s.next_at LIMIT 12`,
      )
      .all(now) as unknown as (Schedule & { owner: string })[];
  }
  advanced(s: Schedule, now: number, run: string | null, error: string | null) {
    const next = nextOccurrence(s, now);
    this.db
      .prepare(
        'UPDATE schedules SET next_at=?,enabled=?,last_at=?,last_run=?,error=? WHERE id=? AND enabled=1 AND next_at=?',
      )
      .run(next, next === null ? 0 : 1, now, run, error, s.id, s.nextAt);
  }
}
