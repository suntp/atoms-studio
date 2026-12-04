import type { ContextMeter, LinkSource, Question } from './workbench.ts';
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type StateSnapshot = { value: Json; rev: number };
export type SourceFile = { path: string; content: string };
export type VisualEdit = {
  selector: string;
  styles?: Record<string, string>;
  texts?: Record<string, string>;
};
export type ProjectFramework = 'vanilla' | 'react';
export type ProjectSource = { files: SourceFile[]; edits: VisualEdit[]; reactRuntime?: string };
export type Artifact = {
  title: string;
  summary: string;
  html: string;
  css: string;
  js: string;
  source?: ProjectSource;
};
export type ModelId = 'gpt-6.2-sol' | 'gpt-6.2-astra';
export type ModelChoice = 'default' | ModelId;
export const MODEL_NAMES: Record<ModelId, string> = {
  'gpt-6.2-sol': 'GPT-6.2 Sol',
  'gpt-6.2-astra': 'GPT-6.2 Astra',
};
export type Catalog = { defaultId: ModelId; available: ModelId[] };
export type Trace = { key: string; label: string; at: number };
export type RunStatus = 'queued' | 'generating' | 'validating' | 'repairing' | 'succeeded' | 'failed';
export const terminal = (status: RunStatus) => status === 'succeeded' || status === 'failed';
export type Guidance = { id: number; prompt: string; at: number; attempt: number | null; files: string[] };
export type SendMode = 'immediate' | 'queue';
export type Run = {
  guidance?: Guidance[];
  id: string;
  projectId: string;
  requestId: string;
  baseId: string | null;
  prompt: string;
  model: ModelId;
  status: RunStatus;
  summary: string | null;
  error: string | null;
  trace: Trace[];
  createdAt: number;
  finishedAt: number | null;
  startedAt: number | null;
  firstResponseAt: number | null;
  waiting: number;
  manual: number;
  versionId: string | null;
  kind: 'app' | 'chat' | 'clarify' | 'report';
  reportBody: string | null;
  liveText: string;
  reasoningSummary: string;
  sources: LinkSource[];
  question: Question | null;
  revision: number;
  attachments: string[];
  agent?: import('./revision.ts').AgentReceipt;
};
export type Project = {
  id: string;
  title: string;
  modelChoice: ModelChoice;
  currentId: string | null;
  updatedAt: number;
};
export type Version = {
  id: string;
  number: number;
  title: string;
  model: string;
  summary: string;
  createdAt: number;
};
export type ProjectDetail = {
  project: Project;
  versions: Version[];
  runs: Run[];
  olderRuns: string | null;
  olderVersions: string | null;
  activeId: string | null;
  nextScheduledAt: number | null;
  context: ContextMeter;
};
export type VersionDetail = {
  version: Version;
  artifact: Artifact;
  state: StateSnapshot;
  sources: LinkSource[];
};
