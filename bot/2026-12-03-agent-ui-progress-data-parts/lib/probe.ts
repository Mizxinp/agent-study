import type { summarize } from './scenarios';

export type Snapshot = {
  ms: number;
  status: 'submitted' | 'streaming' | 'ready' | 'error';
  messages: ReturnType<typeof summarize>;
  reasoningStreaming: boolean;
};

export type TimingSample = {
  ms: number;
  isOpen: boolean | null;
  trigger: string | null;
  isStreaming: boolean;
  states: string[];
};

export type Probe = {
  commits: Snapshot[];
  data: Array<{ ms: number; type: string; id?: string; data: unknown; transient?: boolean }>;
  errors: Array<{ ms: number; name: string; message: string; displayed: Snapshot['messages'] }>;
  samples: TimingSample[];
};

declare global {
  interface Window {
    progressLab?: Probe;
  }
}
