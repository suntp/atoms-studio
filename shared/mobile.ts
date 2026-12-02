import type { Run } from './types.ts';
export type MobilePermission = 'view' | 'control';
export type Verdict = 'pass' | 'changes';
export type MobileReview = {
  versionId: string;
  number: number;
  verdict: Verdict;
  note: string;
  at: number;
  width: number;
  height: number;
  revision: number;
};
export type PairState = {
  id: string;
  phase: 'invited' | 'claimed' | 'active';
  expiresAt: number;
  permission: MobilePermission | null;
  code: string | null;
  activity: number;
};
export type DesktopMobile = { pair: PairState | null; review: MobileReview | null };
export type PhoneStatus =
  | { phase: 'invited' | 'claimed'; expiresAt: number; validFor: number; code: string | null }
  | {
      phase: 'active';
      expiresAt: number;
      validFor: number;
      permission: MobilePermission;
      title: string;
      versionId: string | null;
      busy: boolean;
      activeId: string | null;
      revisionTask?: import('./revision.ts').RevisionProgress[];
      stamp: string;
      review: MobileReview | null;
    };
export type PhoneTurn = Pick<
  Run,
  | 'id'
  | 'prompt'
  | 'status'
  | 'waiting'
  | 'summary'
  | 'liveText'
  | 'reportBody'
  | 'error'
  | 'question'
  | 'sources'
  | 'guidance'
  | 'agent'
  | 'finishedAt'
> & { progress: string };
