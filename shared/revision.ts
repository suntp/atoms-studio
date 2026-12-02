import type { Json, RunStatus, Trace } from './types.ts';
export type PickedElement = { selector: string; tag: string; text: string };
export type RevisionInput = {
  element: PickedElement;
  action: 'auto' | 'inspect' | 'click';
  expectedText: string;
  state: Json;
};
export type ReviewResult = 'pass' | 'fail' | 'inconclusive';
export type AgentReceipt = {
  role: 'builder' | 'verifier';
  base: number;
  candidate: number | null;
  target: PickedElement;
  note: string;
  width: number;
  height: number;
  result: ReviewResult | null;
  reason: string | null;
  billed: number;
  pendingCost: number;
  calls: number;
  tools: { name: string; at: number }[];
  evidence: { original: string; candidate: string; clicked: boolean } | null;
  input: number;
  output: number;
};
export type RevisionProgress = {
  id: string;
  agent: AgentReceipt;
  status: RunStatus;
  trace: Trace[];
  error: string | null;
};
export type BrowserReading = {
  found: boolean;
  tag: string;
  text: string;
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  overflow: boolean;
  styles: Record<string, string>;
  pageText: string;
};
export type Replay = {
  before: BrowserReading;
  after: BrowserReading;
  clicked: boolean;
  errors: number;
};
export type ReplayPair = { original: Replay; candidate: Replay; action?: 'inspect' | 'click' };
