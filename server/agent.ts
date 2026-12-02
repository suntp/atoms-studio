import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { arr, obj, str } from '@earendil-works/pi-schema';
import {
  createRegistry,
  defineExtension,
  defineTool,
  GenerationTask,
  ToolTask,
  Harness,
  hook,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import {
  collapseSystemMessages,
  normalizeContext,
  type TextContent,
  type ImageContent,
} from '@earendil-works/pi-ai';
import { pendingInstruction } from './guidance.ts';
import { ProviderEvents } from './provider-events.ts';
import { pluginExtensions } from './extensions.ts';
import { verifierExtension, verificationInstructions } from './verification.ts';
import { prepareRequest } from './agent-request.ts';
import { decide, routingTool } from './delivery.ts';
import { config, providerModels, PublicError } from './config.ts';
import { Store, type Work } from './store.ts';
import { compileProject, applicationFiles } from './source-project.ts';
import { diagnose } from './validation.ts';

import { agentInstructions, runPrompt } from './prompt.ts';

function toolText(data: unknown) {
  return [{ type: 'text', text: JSON.stringify(data) }] as TextContent[];
}
function readableFailure(reason: unknown) {
  const s = typeof reason === 'string' ? reason : (JSON.stringify(reason) ?? '');
  if (s.includes('访客今日剩余预算')) return '访客今日剩余预算不足以预留本次模型请求，请查看「额度与用量」。';
  if (s.includes('全站今日剩余预算')) return '全站今日剩余预算不足以预留本次模型请求，请查看「额度与用量」。';
  if (/quota|insufficient_quota|budget|预算|额度/i.test(s))
    return '模型额度或今日预算暂不可用。已保存版本仍可打开。';
  if (/401|403|api.key|unauthorized|permission|model_not_found/i.test(s))
    return '当前模型的项目凭证或权限不可用，请检查服务端配置。';
  if (/429|rate.limit/i.test(s)) return '模型服务暂时限流，请稍后重试。';
  if (/timeout|timed.out|connect|network/i.test(s)) return '模型服务连接超时，请稍后重试。';
  if (/response incomplete: max_messages/i.test(s))
    return '模型达到单次响应的消息上限，未能给出完整答复。可缩短问题后再试。';
  if (/turn_limit|上限/i.test(s)) return '本次已达到生成步数上限。请缩小改动范围后重试。';
  if (/检查|候选|源码|过大|样式/.test(s)) return '候选未能通过检查。请缩小改动范围后重试。';
  return '本轮请求未完成。可以补充要求再试，已有对话与版本仍然保留。';
}
function extensions(db: Store, events: ProviderEvents, scope?: string) {
  const chooseDeliverable = defineTool({
    ...routingTool,
    replay: 'safe',
    execute: async ({ intent, format, questions }, api) => {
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
      );
      db.chooseDelivery(r, result);
      return { output: toolText(result) };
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
          return { output: toolText({ title: base.title, files, visualEdits: base.source.edits }) };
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
  const checkApp = defineTool({
    name: 'checkApp',
    description: 'Check the complete new app. Returns candidateId on success, diagnostics otherwise.',
    parameters: obj({ title: str(), summary: str(), files: arr(obj({ path: str(), content: str() })) }),
    replay: 'safe',
    execute: async (a, api) => {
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
        artifact = await compileProject(a.title, a.summary, a.files, db.base(r)?.source.edits ?? []);
        issues = diagnose(artifact);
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
  return defineExtension({
    name: 'atoms-app-builder',
    tools: [chooseDeliverable, progress, readVersion, checkApp, commitApp],
    hooks: [
      hook(ToolTask, {
        beforeTool: (_, api) => {
          if (db.guidance.pending(db.bound(api.conversationId, scope).id))
            return { block: pendingInstruction };
        },
      }),
      hook(GenerationTask, {
        beforeRequest: ({ messages }, api) => {
          const r = db.bound(api.conversationId, scope),
            marker = runPrompt(r.id, '');
          const index = messages.findLastIndex(
            (m) =>
              m.role === 'user' &&
              (typeof m.content === 'string'
                ? m.content
                : m.content
                    .filter((x) => x.type === 'text')
                    .map((x) => x.text)
                    .join('')
              ).startsWith(marker),
          );
          if (index < 0) throw new Error('Run context missing');
          return collapseSystemMessages(
            normalizeContext({
              messages: [
                ...messages.slice(0, index).filter((m) => m.role === 'system'),
                ...messages.slice(index),
              ],
            }),
          );
        },
        beforeProviderRequest: ({ payload }, api) => {
          const r = db.bound(api.conversationId, scope);
          const { body, liveText, sourceLimit } = prepareRequest(db, r, payload as Record<string, unknown>);
          events.begin(r.id, liveText, sourceLimit);
          return { payload: body };
        },
        afterResponse: (message, api) => {
          const r = db.bound(api.conversationId, scope);
          const searches = events.flush(r.id);
          db.settleAttempt(
            r,
            message.responseModel ?? message.model,
            message.usage,
            message.stopReason === 'error' || message.stopReason === 'aborted',
            message.responseId,
            searches,
            message.errorMessage === 'Response incomplete: max_messages' &&
              message.content.every(
                (part) => part.type === 'thinking' || (part.type === 'text' && !part.text.trim()),
              ),
          );
        },
        onYield: (message, api) => {
          const r = db.bound(api.conversationId, scope);
          events.flush(r.id);
          const delivery = db.delivery(r);
          if (db.guidance.pending(r.id)) return { kind: 'continue', continue: pendingInstruction };
          if (delivery && delivery.kind !== 'reply') {
            return {
              kind: 'continue',
              continue:
                'Continue the current turn using its required delivery tool. Retain gathered facts for the final artifact.',
            };
          }
          const text = message.content
            .filter((x) => x.type === 'text')
            .map((x) => x.text)
            .join('\n');
          db.answer(r, events.annotated(r.id, text));
          return undefined;
        },
      }),
    ],
  });
}
export async function createWorker(db: Store) {
  const events = new ProviderEvents(db),
    open = new Set<Harness>();
  async function openRuntime(scope?: string, verify?: Work) {
    const directory = scope ? join(config.directory, 'agents', scope) : config.directory;
    const runtimePath = verify ? join(directory, 'acceptance', verify.id) : directory;
    mkdirSync(runtimePath, { recursive: true, mode: 0o700 });
    const registry = createRegistry(),
      core = verify ? verifierExtension(db, verify, events) : extensions(db, events, scope),
      addons = pluginExtensions(db, scope);
    registry.install(core);
    if (!verify) for (const ext of Object.values(addons)) registry.install(ext);
    const harness = await Harness.open(
      await openNodeSqliteStorage(join(runtimePath, 'pi-runtime.sqlite')),
      {
        models: providerModels,
        registry,
        settings: {
          compaction: { enabled: false },
          retry: { enabled: false, maxRetries: 0 },
          stream: { maxRetries: 0, timeoutMs: 110000, transport: 'sse' },
          toolExecution: 'sequential',
          restartLimit: 2,
        },
      },
      ctx,
    );
    open.add(harness);
    harness.resume();
    return { harness, core, addons };
  }
  let legacy: ReturnType<typeof openRuntime> | undefined;
  const running = new Map<string, Promise<void>>();
  let closing = false;
  async function execute(r: Work) {
    db.startRun(r.id);
    const ticket = db.revisions.ticket(r.id),
      verifying = ticket?.verify === r.id;
    if (ticket && (r.status === 'succeeded' || r.status === 'failed')) {
      db.drain(r.id);
      return;
    }
    if (ticket && !verifying && ticket.source !== r.baseId)
      throw new PublicError(409, '点选后项目基线已变化。请在最新版本重新点选。');
    if (verifying && !ticket.candidate) throw new PublicError(409, '构建未产生候选版本，本次未执行复测。');
    const isolated = r.scope === 'project',
      bundle = await (isolated
        ? openRuntime(r.projectId, verifying ? r : undefined)
        : (legacy ??= openRuntime()));
    const { harness, core, addons } = bundle;
    if (closing) {
      if (open.delete(harness)) await harness.close(ctx);
      return;
    }
    try {
      const profile = db.policy(r);
      const settings = {
        model: { provider: 'openai', modelId: r.model },
        instructions: verifying
          ? verificationInstructions
          : agentInstructions(profile.installed, profile.skills),
        extensions: [
          core,
          ...Object.entries(addons)
            .filter(([id]) => !verifying && profile.installed.some((k) => k === id))
            .map(([, ext]) => ext),
        ],
        maxTurns: config.maxCalls,
        thinkingLevel: profile.effort,
      };
      const conversationId = verifying ? ticket.conversation : r.conversationId;
      const conversation =
        conversationId === null
          ? await harness.createConversation({ ownership: { kind: 'ownerless' }, agent: settings }, ctx)
          : await harness.conversation(conversationId as Parameters<typeof harness.conversation>[0], ctx);
      if (!conversation) throw new Error('Conversation unavailable');
      if (conversationId === null) {
        if (verifying) db.revisions.conversation(r.id, conversation.id);
        else db.conversation(r.projectId, conversation.id, isolated);
      }
      const submissionId = verifying ? ticket.submission : r.submissionId;
      if (submissionId === null) await conversation.configure(settings, ctx);
      const files = verifying ? [] : db.originalUploads(r.id);
      const prompt = runPrompt(
        r.id,
        verifying
          ? JSON.stringify({
              note: ticket.note,
              element: JSON.parse(ticket.input).element,
              action: JSON.parse(ticket.input).action,
              expectedText: JSON.parse(ticket.input).expectedText,
              viewport: [ticket.width, ticket.height],
              source: ticket.base,
              candidate: ticket.number,
            })
          : db.envelope(r.projectId, r.baseId, r.id, r.prompt, files, profile.context),
      );
      const content: (TextContent | ImageContent)[] = [
        { type: 'text', text: prompt },
        ...files.flatMap((f) =>
          f.image ? [{ type: 'image' as const, data: f.image.data, mimeType: f.image.mime }] : [],
        ),
      ];
      const submission =
        (submissionId !== null
          ? await harness.submission(submissionId as Parameters<typeof harness.submission>[0], ctx)
          : undefined) ?? (await conversation.submit({ type: 'input', content, requestId: r.id }, ctx));
      db.submission(r.id, submission.id);
      let finished = await submission.wait(ctx);
      if (!closing && finished.status === 'unanswered' && db.hasRetryableFirstAttempt(r.id)) {
        // Pi reattaches to this same submission when a worker resumes after a restart.
        const retry = await conversation.submit(
          { type: 'input', content, requestId: r.id + ':empty-retry' },
          ctx,
        );
        finished = await retry.wait(ctx);
      }
      if (!closing)
        db.drain(
          r.id,
          finished.status === 'unanswered' ? readableFailure([finished.reason, finished.detail]) : undefined,
        );
    } finally {
      if (isolated && open.delete(harness)) await harness.close(ctx);
    }
  }
  function wake() {
    if (closing) return;
    for (const r of db.pending()) {
      if (running.size >= config.maxActive) break;
      if (running.has(r.projectId)) continue;
      const task = execute(r)
        .catch((e: unknown) => {
          if (!closing)
            db.drain(
              r.id,
              e instanceof PublicError ? e.message : readableFailure(e instanceof Error ? e.message : ''),
            );
        })
        .finally(() => {
          events.release(r.id);
          running.delete(r.projectId);
          if (!closing) setImmediate(wake);
        });
      running.set(r.projectId, task);
    }
  }
  wake();
  return {
    wake,
    async close() {
      closing = true;
      await Promise.allSettled(
        Array.from(open, (h) => {
          open.delete(h);
          return h.close(ctx);
        }),
      );
      await Promise.allSettled(running.values());
    },
  };
}
