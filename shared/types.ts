import type { ContextMeter, LinkSource, Question } from './workbench.ts';
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type StateSnapshot = { value: Json; rev: number };
export type Artifact = { title: string; summary: string; html: string; css: string; js: string };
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
export type Run = {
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
  versionId: string | null;
  kind: 'app' | 'chat' | 'clarify' | 'report';
  reportBody: string | null;
  liveText: string;
  reasoningSummary: string;
  sources: LinkSource[];
  question: Question | null;
  revision: number;
  attachments: string[];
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
  activeId: string | null;
  nextScheduledAt: number | null;
  context: ContextMeter;
};
export type VersionDetail = { version: Version; artifact: Artifact; state: StateSnapshot };
