import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { builderTools } from './builder-tools.ts';
import {
  createRegistry,
  defineExtension,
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
import { config, providerModels, PublicError } from './config.ts';
import { Store, type Work, type AgentScope } from './store.ts';

import { agentInstructions, runPrompt } from './prompt.ts';

function readableFailure(reason: unknown) {
  const s = typeof reason === 'string' ? reason : (JSON.stringify(reason) ?? '');
  if (s.includes('源码输出连续')) return '源码输出连续两次达到上限，已停止重复生成。';
  if (s.includes('任务执行时限')) return '本次任务达到执行时限，已有版本和聊天记录已保留。';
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
function extensions(db: Store, events: ProviderEvents, scope?: AgentScope) {
  return defineExtension({
    name: 'atoms-app-builder',
    tools: builderTools(db, scope),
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
          const context = collapseSystemMessages(
            normalizeContext({
              messages: [
                ...messages.slice(0, index).filter((m) => m.role === 'system'),
                ...messages.slice(index),
              ],
            }),
          );
          // Reopened conversations can carry an older eager skill section. Use this run's frozen directory.
          const system = context.messages[0];
          if (system?.role !== 'system' || !system.sections?.instructions) return context;
          const profile = db.policy(r),
            section =
              '<instructions>\n' +
              agentInstructions(profile.installed, profile.skills, db.guidance.requests(r)) +
              '\n</instructions>';
          return {
            ...context,
            messages: [
              { ...system, sections: { ...system.sections, instructions: section } },
              ...context.messages.slice(1),
            ],
          };
        },
        afterResponse: (message, api) => {
          const r = db.bound(api.conversationId, scope);
          const searches = events.flush(r.id);
          const cutoff = message.stopReason === 'length' && db.delivery(r)?.kind === 'page';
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
            cutoff,
          );
          if (cutoff)
            db.trace(
              r.id,
              'cutoff-' + db.buildCutoffs(r.id),
              '本次源码输出达到长度上限，未完整写入的文件需要分批生成。',
            );
        },
        onYield: (message, api) => {
          const r = db.bound(api.conversationId, scope);
          events.flush(r.id);
          const delivery = db.delivery(r);
          if (db.guidance.pending(r.id)) return { kind: 'continue', continue: pendingInstruction };
          if (delivery?.kind === 'page' && message.stopReason === 'length') {
            if (db.buildCutoffs(r.id) >= 2) return;
            return {
              kind: 'continue',
              continue:
                'Your last output was cut off. Keep saved draft files. Write one short, complete file at a time; avoid decorative code and use the required src/ paths.',
            };
          }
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
  async function openRuntime(work?: Work, verify = false) {
    const scope = work?.scope === 'task' ? { runId: work.id } : work?.projectId;
    const directory = work ? join(config.directory, 'agents', work.projectId) : config.directory;
    const runtimePath =
      verify && work
        ? join(directory, 'acceptance', work.id)
        : work?.scope === 'task'
          ? join(directory, 'runs', work.id)
          : directory;
    mkdirSync(runtimePath, { recursive: true, mode: 0o700 });
    const registry = createRegistry(),
      core = verify && work ? verifierExtension(db, work, events) : extensions(db, events, scope),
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
    const isolated = r.scope !== 'legacy',
      bundle = await (isolated ? openRuntime(r, verifying) : (legacy ??= openRuntime()));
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
          : agentInstructions(profile.installed, profile.skills, db.guidance.requests(r)),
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
        else if (r.scope === 'task') db.taskConversation(r.id, conversation.id);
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
