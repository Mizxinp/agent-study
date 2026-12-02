import type { ChatStatus } from 'ai';
import type { messagesView, requestView, TraceEvent } from './trace';

export type Snapshot = {
  at: number;
  status: ChatStatus;
  requests: number;
  messages: ReturnType<typeof messagesView>;
  queue: ReturnType<typeof messagesView>;
};

export type Evidence = {
  transport: 'Next HTTP' | 'direct POST' | 'Node';
  elapsedMs: number;
  failure?: string;
  requests?: ReturnType<typeof requestView>[];
  server?: TraceEvent[];
  statuses?: { at: number; status: ChatStatus }[];
  finishes?: { at: number; messageId: string; isAbort?: boolean }[];
  aborts?: { at: number; request: number }[];
  snapshots?: Record<string, Snapshot>;
  timings?: Record<string, { elapsedMs: number; timedOut: boolean }>;
  facts?: Record<string, unknown>;
};

export const caseIds = [
  'H1', 'H1 control', 'H2', 'H3', 'H3 preliminary',
  'H4a', 'H4b', 'H4c', 'H4d', 'H5', 'H5 control',
  'H6a', 'H6b', 'H6c', 'H7a', 'H7b',
] as const;

export type CaseId = typeof caseIds[number];
export type Observations = Record<CaseId, Evidence>;
