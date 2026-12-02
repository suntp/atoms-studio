import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  createReadTool,
  createSyntheticSourceInfo,
  formatSkillsForPrompt,
  loadSkills,
  type Skill,
  type ReadOperations,
  type ReadToolInput,
} from '@earendil-works/pi-coding-agent';
import type { AgentSkill, PluginId, Profile } from '../shared/workbench.ts';
import { skillMetadata } from './skill-metadata.ts';
import type { Work, Store } from './store.ts';

const cwd = '/atoms',
  root = fileURLToPath(new URL('./bundled-skills/', import.meta.url));
// Pi discovers only shipped resources. Personal and machine-wide Pi directories are outside this service.
const catalog = loadSkills({ cwd: root, agentDir: root, skillPaths: [root], includeDefaults: false }).skills;
const shipped = new Map(catalog.map((s) => [s.name, s]));
const resourceName = (id: PluginId) => id.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
const location = (kind: 'builtin' | 'installed', id: string) =>
  cwd + '/skills/' + kind + '/' + id + '/SKILL.md';
function visibleSkill(name: string, description: string, path: string, disabled = false): Skill {
  return {
    name,
    description,
    filePath: path,
    baseDir: dirname(path),
    sourceInfo: createSyntheticSourceInfo(path, {
      source: 'atoms',
      scope: 'project',
      baseDir: dirname(path),
    }),
    disableModelInvocation: disabled,
  };
}
export function pluginIndex(installed: PluginId[]) {
  return installed.map((id) => {
    const s = shipped.get(resourceName(id));
    if (!s) throw new Error('Bundled Pi skill is missing: ' + id);
    return {
      id,
      ...visibleSkill(s.name, s.description, location('builtin', resourceName(id)), s.disableModelInvocation),
    };
  });
}
export function skillIndex(
  skills: AgentSkill[] = [],
  installed: PluginId[] = [],
  request: string | string[] = '',
) {
  const used = new Set<string>(pluginIndex(installed).map((s) => s.name));
  return skills.map((s) => {
    let name = s.name;
    while (used.has(name)) name += ' [' + s.id + ']';
    used.add(name);
    const command = '/skill:' + name,
      explicit = (Array.isArray(request) ? request : [request]).some(
        (text) =>
          text.trim() === command ||
          text.trimStart().startsWith(command + ' ') ||
          text.trimStart().startsWith(command + '\n'),
      );
    return {
      id: s.id,
      ...visibleSkill(
        name,
        s.description,
        location('installed', s.id),
        !!s.disableModelInvocation && !explicit,
      ),
    };
  });
}
export function skillPrompt(
  installed: PluginId[],
  skills: AgentSkill[] = [],
  request: string | string[] = '',
) {
  return formatSkillsForPrompt(
    [...pluginIndex(installed), ...skillIndex(skills, installed, request)],
    'read',
  );
}
// These operations are replaced per call. The schema and line/byte paging come from Pi's read tool.
const unavailable = async () => {
  throw new Error('An active project is required');
};
export const readDefinition = createReadTool(cwd, {
  operations: { access: unavailable, readFile: unavailable },
});

export class SkillLibrary {
  constructor(private db: DatabaseSync) {}
  migrateInvocationFlags() {
    const snapshots = this.db
      .prepare(
        `SELECT DISTINCT b.id AS bodyId,b.instructions FROM skill_bodies b WHERE instr(b.instructions,'disable-model-invocation')>0`,
      )
      .all();
    const update = this.db.prepare(`UPDATE runs SET profile_json=json_set(profile_json,
      '$.skills['||(SELECT s.key FROM json_each(runs.profile_json,'$.skills') s WHERE json_extract(s.value,'$.id')=?)||'].disableModelInvocation',json('true'))
      WHERE id=?`);
    const refs = this.db.prepare('SELECT run_id,skill_id FROM run_skill_snapshots WHERE body_id=?');
    for (const item of snapshots)
      if (skillMetadata(String(item.instructions), { name: '', description: '' }).disableModelInvocation)
        for (const ref of refs.all(item.bodyId)) update.run(ref.skill_id, ref.run_id);
  }
  freeze(owner: string, run: string) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO skill_bodies(instructions) SELECT instructions FROM visitor_skills WHERE owner=? AND enabled=1',
      )
      .run(owner);
    this.db
      .prepare(
        `INSERT INTO run_skill_snapshots SELECT ?,s.id,b.id FROM visitor_skills s JOIN skill_bodies b ON b.instructions=s.instructions WHERE s.owner=? AND s.enabled=1`,
      )
      .run(run, owner);
  }
  async read(
    db: Store,
    r: Work,
    profile: Profile,
    args: ReadToolInput,
    callId: string,
    signal?: AbortSignal,
  ) {
    const builtin = pluginIndex(profile.installed).find(
      (s) => s.filePath === args.path && !s.disableModelInvocation,
    );
    const user = skillIndex(profile.skills, profile.installed, db.guidance.requests(r)).find(
      (s) => s.filePath === args.path && !s.disableModelInvocation,
    );
    const file = args.path.startsWith('/atoms/project/')
      ? args.path.slice('/atoms/project/'.length)
      : args.path;
    const projectFile =
      !builtin &&
      !user &&
      profile.installed.includes('files') &&
      !file.startsWith('/') &&
      db.workspace.files(r.projectId).some((f) => f.path === file);
    if (!builtin && !user && !projectFile)
      throw new Error('Choose a listed SKILL.md or a file in the current project.');
    const allowed = projectFile ? cwd + '/project/' + file : args.path;
    const check = (p: string) => {
      if (p !== allowed) throw new Error('File is outside this task.');
    };
    const operations: ReadOperations = {
      access: async (p) => check(p),
      readFile: async (p) => {
        check(p);
        if (builtin) return readFileSync(shipped.get(resourceName(builtin.id))!.filePath);
        const body = user
          ? this.db
              .prepare(
                'SELECT b.instructions FROM run_skill_snapshots s JOIN skill_bodies b ON b.id=s.body_id WHERE s.run_id=? AND s.skill_id=?',
              )
              .get(r.id, user.id)?.instructions
          : db.workspace.read(r.projectId, file);
        if (typeof body !== 'string') throw new Error('File unavailable in this run.');
        return Buffer.from(body);
      },
    };
    const result = await createReadTool(cwd, { operations }).execute(
      callId,
      { ...args, path: allowed },
      signal,
    );
    const name = builtin?.name ?? user?.name;
    db.trace(r.id, 'pi-read-' + callId, '调用工具 · read · ' + (name ?? file));
    return result.content;
  }
}
