import { countText } from './tokens.ts';
import { defineExtension, defineTool } from '@earendil-works/pi-durable';
import { arr, obj, str } from '@earendil-works/pi-schema';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import type { PluginId } from '../shared/workbench.ts';
import { Store, type AgentScope } from './store.ts';
import { runTerminal } from './terminal.ts';
import { checkReport, renderReport, reportReferences, reportSchema } from './reports.ts';
import { diagnose } from './validation.ts';
import { reportingWindow } from './delivery.ts';
import { compareEditions, comparisonSchema, snapshot, type Comparison } from './report-editions.ts';
import type { AnalysisReport } from './reports.ts';

const output = (value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }];
export function pluginExtensions(db: Store, scope?: AgentScope) {
  const access = (conversation: number, required: PluginId) => {
    const r = db.bound(conversation, scope);
    db.guidance.requireCurrent(r.id);
    if (!db.policy(r).installed.includes(required)) throw new Error('This plugin is disabled for this run.');
    const delivery = db.delivery(r);
    if (delivery?.kind === 'pending' || (delivery?.kind.startsWith('report') && required !== 'deepReports'))
      throw new Error('This tool is not available during the current delivery phase.');
    return r;
  };
  const publish = (report: AnalysisReport, conversation: number, comparison?: Comparison) => {
    const r = access(conversation, 'deepReports'),
      delivery = db.delivery(r);
    if (delivery?.kind !== 'report' && delivery?.kind !== 'report_page')
      throw new Error('No report requested for this turn.');
    if (r.status === 'succeeded')
      return { output: output({ published: true }), control: { terminate: true as const } };
    if (
      db.guidance.search(r, db.policy(r).installed.includes('search')) !== 'disabled' &&
      db.researchPasses(r.id) < 2
    )
      return {
        isError: true,
        output: output({ diagnostics: ['Finish both evidence passes before publishing.'] }),
      };
    const refs = reportReferences(
      db.savedLive(r.id).sources,
      db.uploads(r.id).map((f) => f.name),
    );
    const problems = checkReport(report, refs);
    if (problems.length)
      return {
        isError: true,
        output: output({ diagnostics: problems, references: refs.map((s) => s.id) }),
      };
    const edition = db.editions.context(r.id),
      record = snapshot(report, refs);
    let delta;
    try {
      delta = edition ? compareEditions(edition, record, comparison) : [];
    } catch (e) {
      return { isError: true, output: output({ diagnostics: [String(e)] }) };
    }
    const { markdown, artifact } = renderReport(
      report,
      refs,
      delivery.asOf,
      reportingWindow(db.guidance.text(r), delivery.asOf),
      delta,
    );
    const webpage = delivery.kind === 'report_page';
    if (webpage) {
      const diagnostics = diagnose(artifact);
      if (diagnostics.length) return { isError: true, output: output({ diagnostics }) };
    }
    const versionId = db.transaction(() => {
      db.trace(r.id, 'report-reviewed', '已核对报告结构与引用编号');
      const version = webpage ? db.commit(r, db.stage(r, artifact), markdown) : null;
      if (!webpage) db.answer(r, markdown, undefined, true);
      if (edition) db.editions.save(r.id, edition, record);
      return version;
    });
    return { output: output({ published: true, versionId }), control: { terminate: true as const } };
  };
  return {
    deepReports: defineExtension({
      name: 'atoms-deep-reports',
      tools: [
        defineTool({
          name: 'publishAnalysisReport',
          description:
            'Validate and publish the full structured analysis. Each finding separates observed evidence from interpretation. Cite supplied IDs in refs; timeline may be empty for non-temporal topics.',
          parameters: reportSchema,
          replay: 'safe',
          execute: async (report, api) => publish(report, api.conversationId),
        }),
        defineTool({
          name: 'publishReportEdition',
          description:
            'Publish a scheduled report and match its 1-based topics to the previous edition. Use previous=0 for new topics. Distinguish evidence from conclusions.',
          parameters: obj({ report: reportSchema, comparison: comparisonSchema }),
          replay: 'safe',
          execute: async ({ report, comparison }, api) => publish(report, api.conversationId, comparison),
        }),
      ],
    }),
    statistics: defineExtension({
      name: 'atoms-statistics',
      tools: [
        defineTool({
          name: 'textStatistics',
          description: 'Count lines, characters and estimated model tokens in one project file.',
          parameters: obj({ path: str() }),
          replay: 'safe',
          execute: async ({ path }, api) => {
            const r = access(api.conversationId, 'statistics'),
              t = db.workspace.read(r.projectId, path);
            db.trace(r.id, 'stats-' + api.callId, '统计文件 ' + path.slice(0, 100));
            return {
              output: output({
                lines: t ? t.split(/\r?\n/).length : 0,
                characters: Array.from(t).length,
                tokens: countText(t),
              }),
            };
          },
        }),
      ],
    }),
    files: defineExtension({
      name: 'atoms-files',
      tools: [
        defineTool({
          name: 'listFiles',
          description: 'List the files in this project workspace.',
          parameters: obj({}),
          replay: 'safe',
          execute: async (_, api) => {
            const r = access(api.conversationId, 'files');
            db.trace(r.id, 'files-' + api.callId, '列出项目文件');
            return { output: output(db.workspace.files(r.projectId)) };
          },
        }),
        defineTool({
          name: 'readFile',
          description: 'Read a UTF-8 file in the current project.',
          parameters: obj({ path: str() }),
          replay: 'safe',
          execute: async ({ path }, api) => {
            const r = access(api.conversationId, 'files');
            db.trace(r.id, 'file-' + api.callId, '读取文件 ' + path.slice(0, 100));
            return { output: output(db.workspace.read(r.projectId, path)) };
          },
        }),
        defineTool({
          name: 'writeFile',
          description: 'Save UTF-8 text to a project-relative file. Use for documents and requested files.',
          parameters: obj({ path: str(), content: str() }),
          replay: 'safe',
          execute: async ({ path, content }, api) => {
            const r = access(api.conversationId, 'files');
            const saved = db.transaction(() =>
              db.workspace.receipt(r.id, api.callId, () => db.workspace.write(r.projectId, path, content)),
            );
            db.trace(r.id, 'file-' + api.callId, '已保存文件 ' + saved.path);
            return { output: output(saved) };
          },
        }),
      ],
    }),
    terminal: defineExtension({
      name: 'atoms-terminal',
      tools: [
        defineTool({
          name: 'terminal',
          description:
            'Run a local text command in the current project. pwd, ls, cat, echo, head, tail, wc, sort, uniq, grep. Pipes and > for project files. No external programs/network.',
          parameters: obj({ command: str() }),
          replay: 'safe',
          execute: async ({ command }, api) => {
            const r = access(api.conversationId, 'terminal');
            const result = db.transaction(() =>
              db.workspace.receipt(r.id, api.callId, () => runTerminal(db.workspace, r.projectId, command)),
            );
            db.trace(
              r.id,
              'terminal-' + api.callId,
              '终端 ' + command.slice(0, 80) + ' · ' + result.output.slice(0, 80),
            );
            return { output: output(result) };
          },
        }),
      ],
    }),
    inspection: defineExtension({
      name: 'atoms-inspection',
      tools: [
        defineTool({
          name: 'inspectUI',
          description:
            'Read actual layout measurements from the most recent browser preview of the baseline. If not measured, tell the user to open the preview.',
          parameters: obj({}),
          replay: 'safe',
          execute: async (_, api) => {
            const r = access(api.conversationId, 'inspection');
            const report = db.workspace.getAudit(r.baseId);
            db.trace(r.id, 'inspection-' + api.callId, report ? '读取浏览器渲染检查' : '等待浏览器渲染检查');
            return { output: output(report ?? { measured: false }) };
          },
        }),
      ],
    }),
    clarify: defineExtension({
      name: 'atoms-clarify',
      tools: [
        defineTool({
          name: 'clarify',
          description:
            'Ask a focused question when a material decision is missing. Supply 2–5 useful options. The user can also type freely.',
          parameters: obj({ question: str(), options: arr(str()) }),
          replay: 'safe',
          execute: async ({ question, options }, api) => {
            if (
              !question.trim() ||
              question.length > 500 ||
              options.length < 2 ||
              options.length > 5 ||
              options.some((x) => !x.trim() || x.length > 180)
            )
              throw new Error('Provide a short question and 2–5 concise options.');
            const r = access(api.conversationId, 'clarify'),
              delivery = db.delivery(r);
            if (delivery && delivery.kind !== 'reply')
              throw new Error('The current deliverable is already specified.');
            db.trace(r.id, 'clarify', '等待用户选择');
            db.answer(r, question, { question, options });
            return { output: output({ asked: true }), control: { terminate: true } };
          },
        }),
      ],
    }),
    documents: defineExtension({
      name: 'atoms-documents',
      tools: [
        defineTool({
          name: 'readDocument',
          description:
            'Read a previously uploaded attachment in this project by its exact name; use an empty name to list available names. Images use vision.',
          parameters: obj({ name: str() }),
          replay: 'safe',
          execute: async ({ name }, api) => {
            const r = access(api.conversationId, 'documents');
            if (!name) return { output: output(db.documentNames(r.projectId)) };
            const file = db.document(r.projectId, name);
            db.trace(r.id, 'document-' + api.callId, '读取附件 ' + file.name);
            const blocks: (TextContent | ImageContent)[] = output({ name: file.name, text: file.text });
            if (file.image) blocks.push({ type: 'image', data: file.image.data, mimeType: file.image.mime });
            return { output: blocks };
          },
        }),
      ],
    }),
  };
}
