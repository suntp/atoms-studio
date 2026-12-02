import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { skillMetadata } from './skill-metadata.ts';
import { PublicError } from './config.ts';
import {
  officialMarket,
  type MarketEntry,
  type SkillDoc,
  type InstalledSkill,
  type Shelf,
} from '../shared/market.ts';

const repository = /^[a-z0-9][\w.-]{0,65}\/[a-z0-9][\w.-]{0,95}$/i;
export function marketRepo(raw: unknown) {
  const s =
    typeof raw === 'string'
      ? raw
          .trim()
          .replace(/^https:\/\/github\.com\//i, '')
          .replace(/\/$/, '')
          .replace(/\.git$/, '')
          .toLowerCase()
      : '';
  if (!repository.test(s) || s.includes('..'))
    throw new PublicError(400, '请使用公开 GitHub 仓库，格式为 owner/repo。');
  return s;
}
const cache = new Map<string, { value: Promise<string>; until: number }>();
async function readRemote(url: string, limit = 1_600_000): Promise<string> {
  const current = cache.get(url);
  if (current && current.until > Date.now()) return current.value;
  const call = (async () => {
    let response;
    try {
      response = await fetch(url, {
        headers: { 'user-agent': 'Atoms-Studio-Market' },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new PublicError(502, '暂时无法连接 GitHub 插件目录。');
    }
    if (!response.ok)
      throw new PublicError(
        response.status === 404 ? 404 : 502,
        response.status === 404 ? '目录或技能文件不存在。' : 'GitHub 目录暂时限流或不可用。',
      );
    const reader = response.body!.getReader(),
      chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > limit) {
          await reader.cancel();
          throw new PublicError(413, '远程清单或技能文件过大。');
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8');
  })();
  if (cache.size >= 80) cache.delete(cache.keys().next().value!);
  cache.set(url, { value: call, until: Date.now() + 900000 });
  try {
    return await call;
  } catch (e) {
    if (!(e instanceof PublicError) || e.status !== 404) cache.delete(url);
    throw e;
  }
}
function safePath(path: unknown) {
  if (typeof path !== 'string') return null;
  const clean = path.replace(/^\.\//, '').replace(/\/$/, '');
  return clean.length <= 220 &&
    clean.split('/').every((p) => /^[a-z\d_-][\w.-]*$/i.test(p) && !p.includes('..'))
    ? clean
    : null;
}
type Location = { repo: string; ref: string; dir: string };
function location(source: unknown, repo: string): Location | null {
  if (typeof source === 'string') {
    if (source === '.' || source === './') return { repo, ref: 'HEAD', dir: '' };
    const dir = safePath(source);
    return dir ? { repo, ref: 'HEAD', dir } : null;
  }
  if (!source || typeof source !== 'object') return null;
  const v = source as Record<string, string>,
    dir = v.path ? safePath(v.path) : '';
  if (dir === null) return null;
  if (v.type === 'local' || v.source === 'local') return { repo, ref: 'HEAD', dir };
  if (!['github', 'git-subdir', 'url'].includes(v.source)) return null;
  try {
    const ref = v.sha || v.ref || 'HEAD';
    if (!/^[\w.-]{1,100}$/.test(ref)) return null;
    return { repo: marketRepo(v.repo || v.url), ref, dir };
  } catch {
    return null;
  }
}
async function manifest(repo: string) {
  const root = 'https://raw.githubusercontent.com/' + marketRepo(repo) + '/HEAD/';
  let format = 'claude',
    raw: string;
  try {
    raw = await readRemote(root + '.claude-plugin/marketplace.json');
  } catch (e) {
    if (!(e instanceof PublicError) || e.status !== 404) throw e;
    format = 'grok';
    try {
      raw = await readRemote(root + '.grok-plugin/marketplace.json');
    } catch (err) {
      if (err instanceof PublicError && err.status === 404)
        throw new PublicError(404, '该仓库缺少 Claude 或 Grok 插件市场清单。');
      throw err;
    }
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new PublicError(422, '市场清单不是有效的 JSON。');
  }
  if (!Array.isArray(data?.plugins)) throw new PublicError(422, '市场清单缺少 plugins 列表。');
  const plugins = (
    data.plugins as {
      name: string;
      description?: string;
      category?: string;
      author?: { name?: string };
      source: unknown;
      skills?: string[];
    }[]
  )
    .filter((x) => x && typeof x.name === 'string' && /^[\w.-]{1,100}$/.test(x.name))
    .slice(0, 1500);
  return { plugins, format, root };
}
export async function catalogEntries(repo: string): Promise<MarketEntry[]> {
  const { plugins } = await manifest(repo);
  return plugins
    .map((x) => ({
      name: x.name,
      description: String(x.description || '').slice(0, 650),
      category: String(x.category || 'community').slice(0, 50),
      publisher: String(x.author?.name || repo.split('/')[0]).slice(0, 80),
    }))
    .sort(
      (a, b) =>
        Number(b.name === 'frontend-design') - Number(a.name === 'frontend-design') ||
        a.name.localeCompare(b.name),
    );
}
export async function remoteDocs(repo: string, plugin: string): Promise<SkillDoc[]> {
  const { plugins, format, root } = await manifest(repo);
  const entry = plugins.find((x) => x.name === plugin),
    loc = entry && location(entry.source, repo);
  if (!entry || !loc) throw new PublicError(422, '这个条目没有可导入的 GitHub 技能目录。');
  const paths = (...parts: string[]) => parts.filter(Boolean).join('/');
  const raw = 'https://raw.githubusercontent.com/' + loc.repo + '/' + encodeURIComponent(loc.ref) + '/';
  async function load(dir: string): Promise<SkillDoc> {
    const file = paths(dir, 'SKILL.md'),
      doc = (await readRemote(raw + file, 90000)).trim();
    if (!doc || doc.length > 35000) throw new PublicError(422, '技能为空或超过 35,000 字符。');
    const name = dir.split('/').at(-1) || plugin;
    return {
      id: createHash('sha256')
        .update(repo + '/' + plugin + '/' + file)
        .digest('hex')
        .slice(0, 32),
      ...skillMetadata(doc, { name, description: String(entry!.description || '').slice(0, 1024) }),
      instructions: doc,
    };
  }
  const declared = Array.isArray(entry.skills)
    ? entry.skills.map(safePath).filter((p): p is string => !!p)
    : [];
  let dirs = declared.map((d) => paths(loc.dir, d));
  if (!dirs.length && format === 'grok') {
    try {
      const index = JSON.parse(await readRemote(root + '.grok-plugin/plugin-index.json'));
      const meta = index.plugins?.[plugin];
      if (meta?.components && (loc.ref === 'HEAD' || meta.sha === loc.ref) && !meta.components.skills?.length)
        throw new PublicError(422, '此插件仅提供 MCP、命令或其他组件，没有可导入的 SKILL.md。');
      if ((loc.ref === 'HEAD' || meta?.sha === loc.ref) && Array.isArray(meta?.components?.skills)) {
        dirs = meta.components.skills.flatMap((skill: { name?: unknown }) =>
          typeof skill?.name === 'string' && /^[\w-]+$/.test(skill.name)
            ? [paths(loc.dir, 'skills', skill.name)]
            : [],
        );
      }
    } catch (e) {
      if (!(e instanceof SyntaxError) && (!(e instanceof PublicError) || e.status !== 404)) throw e;
    }
  }
  if (!dirs.length) {
    const base = paths(loc.dir, 'skills');
    try {
      const list = JSON.parse(
        await readRemote(
          'https://api.github.com/repos/' +
            loc.repo +
            '/contents/' +
            base +
            '?ref=' +
            encodeURIComponent(loc.ref),
        ),
      );
      if (Array.isArray(list))
        dirs = list.filter((x) => x.type === 'dir' && safePath(x.name)).map((x) => paths(base, x.name));
    } catch (e) {
      if (!(e instanceof PublicError) || e.status !== 404) throw e;
    }
    if (!dirs.length) dirs = [paths(base, plugin)];
  }
  const results = await Promise.allSettled(dirs.slice(0, 12).map(load));
  const good = results.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []));
  if (!good.length) {
    const failure = results.find(
      (x) => x.status === 'rejected' && x.reason instanceof PublicError && x.reason.status !== 404,
    );
    if (failure && failure.status === 'rejected') throw failure.reason;
    throw new PublicError(422, '未找到兼容的 SKILL.md。此条目可能只提供 MCP、命令、代理或钩子。');
  }
  return good;
}
export class MarketStore {
  constructor(private db: DatabaseSync) {}
  sources(owner: string): string[] {
    const rows = this.db
      .prepare('SELECT repo,enabled FROM marketplace_sources WHERE owner=? ORDER BY repo')
      .all(owner);
    return [
      ...(rows.some((r) => r.repo === officialMarket) ? [] : [officialMarket]),
      ...rows.filter((r) => r.enabled).map((r) => String(r.repo)),
    ];
  }
  requireSource(owner: string, repo: string) {
    if (!this.sources(owner).includes(repo)) throw new PublicError(404, '此市场尚未连接。');
  }
  source(owner: string, repo: string, enable: boolean) {
    if (enable && !this.sources(owner).includes(repo) && this.sources(owner).length >= 8)
      throw new PublicError(429, '最多连接八个插件市场。');
    if (!enable && repo !== officialMarket)
      this.db.prepare('DELETE FROM marketplace_sources WHERE owner=? AND repo=?').run(owner, repo);
    else
      this.db
        .prepare(
          'INSERT INTO marketplace_sources VALUES(?,?,?) ON CONFLICT(owner,repo) DO UPDATE SET enabled=excluded.enabled',
        )
        .run(owner, repo, Number(enable));
  }
  refreshImportedMetadata() {
    const update = this.db.prepare(
      'UPDATE visitor_skills SET name=?,description=?,manual_only=? WHERE owner=? AND id=?',
    );
    const rows = this.db
      .prepare('SELECT owner,id,name,description,instructions,source FROM visitor_skills')
      .all();
    for (const row of rows) {
      const meta = skillMetadata(String(row.instructions), {
        name: String(row.name),
        description: String(row.description),
      });
      update.run(
        row.source === 'custom' ? row.name : meta.name,
        row.source === 'custom' ? row.description : meta.description,
        Number(meta.disableModelInvocation),
        row.owner,
        row.id,
      );
    }
  }
  skills(owner: string): InstalledSkill[] {
    return this.db
      .prepare(
        'SELECT id,name,description,instructions,source,enabled FROM visitor_skills WHERE owner=? ORDER BY name,id',
      )
      .all(owner)
      .map((r) => ({ ...r, enabled: !!r.enabled })) as InstalledSkill[];
  }
  shelf(owner: string): Shelf {
    return { sources: this.sources(owner), skills: this.skills(owner) };
  }
  save(owner: string, skill: SkillDoc, source: string) {
    if (
      !skill ||
      typeof skill.id !== 'string' ||
      !/^[\w-]{1,80}$/.test(skill.id) ||
      typeof skill.name !== 'string' ||
      !skill.name.trim() ||
      skill.name.length > 100 ||
      typeof skill.instructions !== 'string' ||
      !skill.instructions.trim() ||
      skill.instructions.length > 35000 ||
      typeof skill.description !== 'string' ||
      skill.description.length > 1024
    )
      throw new PublicError(400, '请填写短名称、说明和最多 35,000 字符的技能指令。');
    const old = this.db
      .prepare('SELECT source FROM visitor_skills WHERE owner=? AND id=?')
      .get(owner, skill.id);
    if (old && old.source !== source) throw new PublicError(409, '技能来源不匹配。');
    if (
      !old &&
      Number(this.db.prepare('SELECT count(*) AS n FROM visitor_skills WHERE owner=?').get(owner)?.n) >= 32
    )
      throw new PublicError(429, '最多保存 32 个自选技能。');
    this.db
      .prepare(
        'INSERT INTO visitor_skills(owner,id,name,description,instructions,source,manual_only) VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET name=excluded.name,description=excluded.description,instructions=excluded.instructions,manual_only=excluded.manual_only',
      )
      .run(
        owner,
        skill.id,
        skill.name.trim(),
        skill.description.trim(),
        skill.instructions.trim(),
        source,
        Number(skillMetadata(skill.instructions, skill).disableModelInvocation),
      );
  }
  change(owner: string, id: string, action: unknown) {
    if (action === 'remove') {
      this.db.prepare('DELETE FROM visitor_skills WHERE owner=? AND id=?').run(owner, id);
      return;
    }
    if (action !== 'enable' && action !== 'disable') throw new PublicError(400, '未知插件操作。');
    const changed = this.db
      .prepare('UPDATE visitor_skills SET enabled=? WHERE owner=? AND id=?')
      .run(Number(action === 'enable'), owner, id);
    if (!changed.changes) throw new PublicError(404, '找不到技能。');
  }
}
