import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import type { Message } from '@earendil-works/pi-ai';
import type { Store } from './store.ts';
import { prepareRequest } from './agent-request.ts';
import { verificationRequest } from './verification.ts';
import { maxWindow, type LinkSource } from '../shared/workbench.ts';
import type { ModelId } from '../shared/types.ts';
import { providerModels } from './config.ts';

type PublicBlock = {
  type?: string;
  url?: string;
  title?: string;
  annotations?: PublicBlock[];
  content?: PublicBlock[];
  action?: { sources?: PublicBlock[] };
  id?: string;
  name?: string;
  text?: string;
  phase?: string;
  summary?: PublicBlock[];
  start_index?: number;
  end_index?: number;
};
type Wire = {
  type?: string;
  delta?: string;
  item?: PublicBlock;
  annotation?: PublicBlock;
  response?: { output?: PublicBlock[] };
};
type Snapshot = {
  text: string;
  analysisShown: boolean;
  responded: boolean;
  liveText: boolean;
  sourceLimit: number;
  related: PublicBlock[];
  summary: string;
  summaryAtStart: number;
  sources: LinkSource[];
  searchIds: Set<string>;
  citations: { end: number; url: string }[];
  timer?: ReturnType<typeof setTimeout>;
};
function marker(messages: readonly Message[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    const text =
      typeof m.content === 'string' ? m.content : (m.content.find((c) => c.type === 'text')?.text ?? '');
    const match = /^ATOMS_RUN ([0-9a-f-]{36})\n/.exec(text);
    if (match) return match[1];
  }
}
export class ProviderEvents {
  private states = new Map<string, Snapshot>();
  constructor(private db: Store) {
    const provider = openaiProvider();
    const wrapped: typeof provider = {
      ...provider,
      getModels: () =>
        provider
          .getModels()
          .map((m) =>
            m.id === 'gpt-6.2-sol' || m.id === 'gpt-6.2-astra' ? { ...m, contextWindow: maxWindow } : m,
          ),
      streamSimple: (model, context, options) => {
        const id = marker(context.messages);
        const work = id ? this.db.activeWork(id) : undefined;
        const elapsed = work?.startedAt ? Date.now() - work.startedAt : 0;
        const total = work && this.db.delivery(work)?.kind === 'page' ? 360_000 : 900_000;
        const deadline = AbortSignal.timeout(Math.max(1, Math.min(180_000, total - elapsed)));
        const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
        // Pi normally declares tools and effort inside the transcript on these models.
        // Put them on the request so the current phase can select the effective tool list and effort.
        const requestModel = {
          ...model,
          compat: {
            ...model.compat,
            supportsAdditionalTools: false,
            supportsToolSearch: false,
            supportsMidConvoEffort: false,
          },
        };
        return provider.streamSimple(requestModel, context, {
          ...options,
          signal,
          // Pi isolates extension-hook exceptions. Enforce the reservation at the transport boundary,
          // where a rejected payload prevents the HTTP request from being sent.
          onPayload: async (payload, m) => {
            if (!id) throw Error('Missing task identity');
            if (elapsed >= total) throw Error('任务执行时限已到');
            const raw = ((await options?.onPayload?.(payload, m)) ?? payload) as Record<string, unknown>;
            const r = this.db.activeWork(id);
            if (this.db.revisions.ticket(id)?.verify === id) {
              const body = verificationRequest(this.db, r, raw);
              this.begin(id, false);
              return body;
            }
            const { body, liveText, sourceLimit } = prepareRequest(this.db, r, raw);
            this.begin(id, liveText, sourceLimit);
            return body;
          },
          onResponse: async (r, m) => {
            const value = (k: string) => {
              const x = r.headers[k];
              return x && /^\d+$/.test(x) ? Number(x) : null;
            };
            this.db.workspace.limits(
              model.id as ModelId,
              value('x-ratelimit-remaining-tokens'),
              value('x-ratelimit-remaining-requests'),
            );
            await options?.onResponse?.(r, m);
          },
          onProviderStreamEvent: async (e, m) => {
            if (id) this.accept(id, e as Wire);
            await options?.onProviderStreamEvent?.(e, m);
          },
        });
      },
    };
    providerModels.setProvider(wrapped);
  }
  begin(id: string, liveText = true, sourceLimit = 24) {
    let s = this.states.get(id);
    if (!s) {
      const saved = this.db.savedLive(id);
      s = {
        text: '',
        analysisShown: false,
        responded: false,
        liveText,
        sourceLimit,
        related: [],
        summary: saved.summary,
        summaryAtStart: saved.summary.length,
        sources: saved.sources,
        searchIds: new Set(),
        citations: [],
      };
      this.states.set(id, s);
    }
    s.text = '';
    s.liveText = liveText;
    s.sourceLimit = sourceLimit;
    s.related = [];
    s.searchIds.clear();
    s.citations = [];
    if (s.summary) s.summary += '\n';
    s.summaryAtStart = s.summary.length;
  }
  accept(id: string, e: Wire) {
    const s = this.states.get(id);
    if (!s) return;
    if (
      !s.responded &&
      (e.type === 'response.output_item.added' ||
        (e.delta &&
          (e.type === 'response.output_text.delta' || e.type === 'response.reasoning_summary_text.delta')))
    ) {
      s.responded = true;
      this.db.firstResponse(id);
    }
    const add = (b: PublicBlock) => {
      if (
        !b.url ||
        !/^https?:\/\//i.test(b.url) ||
        b.url.length > 2048 ||
        s.sources.some((x) => x.url === b.url) ||
        s.sources.length >= s.sourceLimit
      )
        return;
      try {
        const u = new URL(b.url);
        if (u.username || u.password) return;
        s.sources.push({ url: u.href, title: (b.title || u.hostname).slice(0, 220) });
      } catch {
        /* Ignore malformed provider links. */
      }
    };
    const item = (b: PublicBlock) => {
      if (b.type === 'reasoning' && s.summary.length === s.summaryAtStart) {
        const published = b.summary
          ?.filter((p) => p.type === 'summary_text' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n');
        if (published) s.summary = (s.summary + published).slice(0, 18000);
      }
      if (b.type === 'message' && b.phase === 'commentary') {
        const line = b.content
          ?.filter((p) => p.type === 'output_text')
          .map((p) => p.text)
          .join('');
        if (line) this.db.trace(id, 'comment-' + b.id, line.slice(0, 260));
      }
      if (b.type === 'web_search_call') {
        if (b.id) s.searchIds.add(b.id);
        for (const x of b.action?.sources ?? []) if (s.related.length < 128) s.related.push(x);
      }
      for (const part of b.content ?? [])
        for (const a of part.annotations ?? [])
          if (a.type === 'url_citation') {
            add(a);
            if (
              a.url &&
              typeof a.end_index === 'number' &&
              !s.citations.some((x) => x.end === a.end_index && x.url === a.url)
            )
              s.citations.push({ end: a.end_index, url: a.url });
          }
    };
    if (e.type === 'response.output_text.delta') {
      if (!s.liveText) return;
      if (!s.text) this.db.trace(id, 'writing', '正在输出回复');
      s.text = (s.text + (e.delta ?? '')).slice(0, 64000);
    } else if (e.type === 'response.reasoning_summary_text.delta')
      s.summary = (s.summary + (e.delta ?? '')).slice(0, 18000);
    else if (e.type === 'response.output_text.annotation.added' && e.annotation) add(e.annotation);
    else if (e.type === 'response.output_item.added' && e.item?.type === 'reasoning') {
      if (!s.analysisShown) {
        s.analysisShown = true;
        this.db.trace(id, 'analyze', '模型正在分析当前输入');
      }
      return;
    } else if (e.type === 'response.output_item.added' && e.item?.type === 'web_search_call') {
      this.db.trace(id, 'search-' + (e.item.id ?? ''), '正在联网检索资料');
      item(e.item);
    } else if (e.type === 'response.output_item.added' && e.item?.type === 'function_call') {
      const names: Record<string, string> = {
        chooseDeliverable: '确定交付形式',
        read: 'Pi 文件读取',
        publishAnalysisReport: '提交深度报告',
        publishReportEdition: '发布本期报告与差异',
        replayMobilePreview: '手机视口重放',
        recordVerification: '记录独立复测结论',
        reportProgress: '发布处理计划',
        readVersion: '读取基线',
        writeAppFiles: '分批写入源码',
        checkApp: '校验候选源码',
        commitApp: '保存应用',
        readFile: '读取文件',
        writeFile: '写入文件',
        terminal: '运行项目终端',
        clarify: '准备澄清卡片',
        inspectUI: '检查渲染',
        readDocument: '解析附件',
        listFiles: '列出文件',
      };
      this.db.trace(id, 'tool-' + e.item.id, '调用工具 · ' + (names[e.item.name ?? ''] ?? '项目工具'));
    } else if (e.type === 'response.output_item.done' && e.item) item(e.item);
    else if (e.type === 'response.completed' || e.type === 'response.incomplete') {
      for (const b of e.response?.output ?? []) item(b);
      for (const related of s.related) add(related);
      s.related = [];
    } else return;
    if (!s.timer) s.timer = setTimeout(() => this.flush(id), 120);
  }
  flush(id: string) {
    const s = this.states.get(id);
    if (!s) return 0;
    if (s.timer) clearTimeout(s.timer);
    s.timer = undefined;
    this.db.live(id, s.text, s.summary, s.sources);
    return s.searchIds.size;
  }
  annotated(id: string, text: string) {
    const s = this.states.get(id);
    if (!s) return text;
    const chars = Array.from(text);
    for (const c of [...s.citations].sort((a, b) => b.end - a.end)) {
      const index = s.sources.findIndex((x) => x.url === c.url);
      if (index >= 0 && c.end >= 0 && c.end <= chars.length && !text.includes(c.url))
        chars.splice(
          c.end,
          0,
          ' [来源 ' + (index + 1) + '](<' + c.url.replace(/[<>\\\s]/g, encodeURIComponent) + '>)',
        );
    }
    return chars.join('');
  }
  release(id: string) {
    const s = this.states.get(id);
    if (s?.timer) clearTimeout(s.timer);
    this.states.delete(id);
  }
}
