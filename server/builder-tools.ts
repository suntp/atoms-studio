import { defineTool } from '@earendil-works/pi-durable';
import { arr, obj, str, unsafe } from '@earendil-works/pi-schema';
import type { TextContent } from '@earendil-works/pi-ai';
import type { ReadToolInput } from '@earendil-works/pi-coding-agent';
import { readDefinition } from './skills.ts';
import { decide, routingTool } from './delivery.ts';
import type { AgentScope, Store } from './store.ts';
import { compileProject, applicationFiles, mergeSourceFiles } from './source-project.ts';
import { diagnose } from './validation.ts';
import { reactPreviewRuntime } from './react-template.ts';
import { checkReactMount } from './verification.ts';
function toolText(data: unknown) {
  return [{ type: 'text', text: JSON.stringify(data) }] as TextContent[];
}
export function builderTools(db: Store, scope?: AgentScope) {
  const chooseDeliverable = defineTool({
    ...routingTool,
    replay: 'safe',
    execute: async ({ intent, format, questions, framework }, api) => {
      const r = db.bound(api.conversationId, scope);
      const current = db.delivery(r);
      if (!current) throw new Error('Legacy run does not need routing.');
      if (current.kind !== 'pending') return { output: toolText(current) };
      const result = decide(
        current,
        intent,
        format,
        questions,
        db.policy(r).installed.includes('deepReports'),
        framework,
      );
      db.chooseDelivery(r, result);
      return { output: toolText(result) };
    },
  });
  const read = defineTool({
    name: readDefinition.name,
    description: readDefinition.description,
    parameters: unsafe<ReadToolInput>({ ...readDefinition.parameters }),
    replay: 'safe',
    execute: async (args, api, ctx) => {
      const r = db.bound(api.conversationId, scope);
      db.guidance.requireCurrent(r.id);
      return { output: await db.skills.read(db, r, db.policy(r), args, api.callId, ctx.abortSignal) };
    },
  });
  const progress = defineTool({
    name: 'reportProgress',
    description: 'Publish a brief user-facing plan for the next concrete steps of a multi-step task.',
    parameters: obj({ message: str() }),
    replay: 'safe',
    execute: async ({ message }, api) => {
      const r = db.bound(api.conversationId, scope);
      const delivery = db.delivery(r);
      if (delivery && delivery.kind !== 'page' && delivery.kind !== 'reply')
        throw new Error('Progress for research is published by the host.');
      const note = message.trim().slice(0, 260);
      if (!note) throw new Error('Empty progress update');
      db.trace(r.id, 'plan-' + api.callId, note);
      return { output: toolText({ published: true }) };
    },
  });
  const readVersion = defineTool({
    name: 'readVersion',
    description:
      'Read the authorized baseline source tree. Use all for application files or a source file path.',
    parameters: obj({ part: str() }),
    replay: 'safe',
    execute: async ({ part }, api) => {
      const r = db.bound(api.conversationId, scope),
        base = db.base(r);
      db.revisions.tool(r.id, api.callId, 'readVersion');
      db.trace(r.id, 'read', '已读取项目基线', 'generating');
      if (!base) return { output: toolText({ initial: true }) };
      if (db.revisions.ticket(r.id)) part = 'all';
      if (base.source) {
        const files = applicationFiles(base.source);
        if (part === 'all')
          return {
            output: toolText({
              title: base.title,
              framework: base.source.reactRuntime ? 'react' : 'vanilla',
              files,
              visualEdits: base.source.edits,
            }),
          };
        const file = files.find((f) => f.path === part);
        if (file) return { output: toolText(file) };
      }
      if (part === 'html' || part === 'css' || part === 'js')
        return { output: toolText({ title: base.title, [part]: base[part] }) };
      return { output: toolText({ title: base.title, html: base.html, css: base.css, js: base.js }) };
    },
  });
  const pageWork = (conversation: number) => {
    const r = db.bound(conversation, scope),
      delivery = db.delivery(r);
    if (delivery && delivery.kind !== 'page') throw new Error('This turn does not permit an app version.');
    return r;
  };
  const fileList = arr(obj({ path: str(), content: str() }));
  const writeAppFiles = defineTool({
    name: 'writeAppFiles',
    description:
      'Save a small batch of complete source files under src/ using the active template. Send only new or changed files. The result lists durable draft paths; checkApp compiles them.',
    parameters: obj({ files: fileList }),
    replay: 'safe',
    execute: async ({ files }, api) => {
      const r = pageWork(api.conversationId);
      db.revisions.tool(r.id, api.callId, 'writeAppFiles');
      try {
        const paths = db.writeSourceDraft(r, files);
        db.trace(
          r.id,
          'files-' + api.callId,
          '已保存草稿 · ' +
            files
              .map((f) => f.path)
              .join('、')
              .slice(0, 130),
        );
        return { output: toolText({ saved: paths }) };
      } catch (e) {
        return {
          isError: true,
          output: toolText({ diagnostics: [e instanceof Error ? e.message : '无法保存源码草稿'] }),
        };
      }
    },
  });
  const checkApp = defineTool({
    name: 'checkApp',
    description:
      'Compile and validate the app. For React revisions or when a draft exists, send only remaining or corrected files (or []). For other builds without drafts, supply the complete source under src/. Returns candidateId or diagnostics.',
    parameters: obj({ title: str(), summary: str(), files: fileList }),
    replay: 'safe',
    execute: async (a, api, ctx) => {
      const r = pageWork(api.conversationId);
      db.revisions.tool(r.id, api.callId, 'checkApp');
      if (r.status === 'failed' || r.status === 'succeeded')
        return {
          isError: true,
          output: toolText({ error: 'run finished' }),
          control: { terminate: true },
        };
      let artifact;
      let issues: string[];
      try {
        const react = db.framework(r) === 'react',
          base = db.base(r)?.source,
          draft = db.sourceDraft(r.id);
        const baseline = base && (react || !base.reactRuntime) ? applicationFiles(base) : [];
        const files = react || draft.length
          ? mergeSourceFiles(mergeSourceFiles(baseline, draft), a.files)
          : a.files;
        const runtime = react ? await reactPreviewRuntime() : null;
        artifact = await compileProject(a.title, a.summary, files, base?.edits ?? [], runtime?.id);
        issues = diagnose(artifact);
        if (runtime && !issues.length) {
          db.rememberPreviewRuntime(runtime);
          if (await checkReactMount(db, r, artifact, ctx.abortSignal))
            db.trace(r.id, 'react-mounted-' + api.callId, 'React 组件已在隔离浏览器挂载');
        }
      } catch (e) {
        issues = [String(e instanceof Error ? e.message : e).slice(0, 450)];
      }
      if (issues.length) {
        const rejected = db.rejected(r, api.callId, issues);
        return {
          isError: true,
          output: toolText({ diagnostics: issues }),
          ...(rejected >= 2 ? { control: { terminate: true } } : {}),
        };
      }
      if (r.invalid >= 2)
        return {
          isError: true,
          output: toolText({ error: 'repair exhausted' }),
          control: { terminate: true },
        };
      return { output: toolText({ ok: true, candidateId: db.stage(r, artifact!) }) };
    },
  });
  const commitApp = defineTool({
    name: 'commitApp',
    description: 'Commit the exact checked candidate to the current project. On success stop.',
    parameters: obj({ candidateId: str() }),
    replay: 'safe',
    execute: async ({ candidateId }, api) => {
      const r = pageWork(api.conversationId);
      db.revisions.tool(r.id, api.callId, 'commitApp');
      const versionId = db.commit(r, candidateId);
      return { output: toolText({ versionId }), control: { terminate: true } };
    },
  });
  return [chooseDeliverable, read, progress, readVersion, writeAppFiles, checkApp, commitApp];
}
