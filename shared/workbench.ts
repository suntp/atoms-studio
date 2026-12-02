import type { ModelId } from './types.ts';
import type { ContextParts, NextContext } from './context.ts';

export type OutputMode = 'auto' | 'page' | 'text';
export const modelIds: ModelId[] = ['gpt-6.2-sol', 'gpt-6.2-astra'];
export const efforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof efforts)[number];
export const maxWindow = 1_050_000;
export const defaultWindow = 400_000;
export type ModelPolicy = { context: number; effort: Effort };
export type Preferences = {
  defaultModel: ModelId;
  models: Record<ModelId, ModelPolicy>;
  installed: PluginId[];
  skills?: AgentSkill[];
};
export const plugins = [
  {
    id: 'files',
    name: '项目文件',
    group: '工作区',
    description: '列出、读取和保存当前会话的文本文件。',
  },
  {
    id: 'terminal',
    name: '项目终端',
    group: '工作区',
    description: '在会话文件上执行 ls、cat、wc、sort 等文本命令和管道。',
  },
  {
    id: 'inspection',
    name: 'UI 渲染检查',
    group: '应用',
    description: '在真实预览中检查溢出、控件标签及页面尺寸。',
  },
  {
    id: 'clarify',
    name: '需求澄清卡片',
    group: '对话',
    description: '在关键需求不明确时给出可选择或补充的回答。',
  },
  {
    id: 'search',
    name: '联网搜索问答',
    group: '研究',
    description: '通过 OpenAI Web Search 查找最新资料，展示可点击的引用。',
  },
  {
    id: 'documents',
    name: '附件解析',
    group: '研究',
    description: '读取 PDF、图片、Word、Excel、PowerPoint 和纯文本。',
  },
  {
    id: 'diagrams',
    name: 'Mermaid 图表',
    group: '展示',
    description: '将回答中的 Mermaid 代码块渲染成可查看的图表。',
  },
  {
    id: 'deepReports',
    name: '深度分析报告',
    group: '研究',
    description: '围绕两个研究问题核对资料，交付含证据、分析、局限和行动建议的网页或文字报告。',
  },
  {
    id: 'statistics',
    name: '文本统计',
    group: '分析',
    description: '统计项目文件的字数、行数与预计 token 数。',
  },
] as const;
export type PluginId = (typeof plugins)[number]['id'];
export const defaultPreferences = (): Preferences => ({
  defaultModel: modelIds[0],
  models: {
    'gpt-6.2-sol': { context: defaultWindow, effort: 'high' },
    'gpt-6.2-astra': { context: defaultWindow, effort: 'high' },
  },
  installed: plugins.filter((p) => p.id !== 'statistics').map((p) => p.id),
});
export type AgentSkill = { id: string; name: string; description: string; disableModelInvocation?: boolean };
export type Profile = ModelPolicy & { installed: PluginId[]; skills?: AgentSkill[] };
export type LinkSource = { title: string; url: string };
export type Question = { question: string; options: string[] };
export type UsageRow = {
  runId: string;
  contextLimit: number | null;
  projectTitle: string;
  number: number;
  model: ModelId;
  startedAt: number;
  input: number;
  output: number;
  cached: number;
  cacheWrites: number;
  cost: number | null;
  reserved: number;
  searches: number;
  outcome: string;
};
export type DailyUsage = {
  day: string;
  input: number;
  output: number;
  cached: number;
  cacheWrites: number;
  cost: number;
  reserved: number;
  requests: number;
  searches: number;
};
export type UsageReport = {
  today: string;
  limit: number;
  remaining: number;
  siteLimit: number;
  visitorRemaining: number;
  siteRemaining: number;
  days: DailyUsage[];
  requests: UsageRow[];
  models: {
    model: ModelId;
    input: number;
    output: number;
    cached: number;
    cost: number;
    providerTokens: number | null;
    providerRequests: number | null;
    observedAt: number | null;
  }[];
};
export type ContextMeter = {
  next?: NextContext;
  parts?: ContextParts;
  awaitingMeasurement?: boolean;
  cacheRate?: number | null;
  stage?: string;
  used: number;
  max: number;
  lastInput: number | null;
  lastOutput: number | null;
  cached: number;
  estimated: boolean;
};
export type Upload = {
  name: string;
  text: string;
  image?: { mime: 'image/png' | 'image/jpeg' | 'image/webp'; data: string };
};
export type FileItem = { path: string; size: number; updatedAt: number };
export type UiAudit = {
  width: number;
  height: number;
  overflow: boolean;
  controls: number;
  unlabelled: number;
  elements: number;
  measuredAt: number;
};
export type ScheduleSpec = {
  projectId: string;
  target?: 'existing' | 'new';
  notification?: 'important' | 'all' | 'none';
  every?: number;
  prompt: string;
  model: ModelId | 'default';
  frequency: 'once' | 'minutely' | 'hourly' | 'daily' | 'weekly' | 'monthly';
  start: number;
  zone: string;
};
export type Schedule = ScheduleSpec & {
  id: string;
  projectTitle: string;
  lastProjectId: string | null;
  enabled: boolean;
  nextAt: number | null;
  lastAt: number | null;
  lastRun: string | null;
  error: string | null;
};
export const tokenLabel = (n: number) =>
  n >= 1000000
    ? (n / 1000000).toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + 'M'
    : n >= 1000
      ? Number((n / 1000).toFixed(1)) + 'K'
      : String(n);

export type ScheduleNotice = {
  id: string;
  projectId: string;
  prompt: string;
  status: string;
  finishedAt: number;
};
