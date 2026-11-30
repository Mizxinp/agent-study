export const modes = ['generateText', 'streamText'] as const;
export const caller = 'code_execution_20260120';
export const containerId = 'local-container-01';
export const providerCallId = 'program-1';

export type Run = {
  modelCalls: number;
  executions: { modelCall: number; toolCallId: string }[];
  finishReason: string;
  stoppedBy: string | null;
  steps: {
    finishReason: string;
    providerCalls: string[];
    providerResults: string[];
    clientResults: string[];
    approvalRequests: string[];
  }[];
  requests: {
    allowedCallers: unknown;
    containerId: unknown;
  }[];
};

export type Mapping =
  | { allowed_callers: unknown; betas: string[] }
  | { error: string };

export type ModeObservations = {
  delayed: Run;
  providerOnly: Run;
  withoutDeferred: Run;
  interrupted: Run;
  approval: Run;
  withoutForwarding: Run;
};

export type Observations = {
  runs: Record<typeof modes[number], ModeObservations>;
  mapping: Mapping;
  history: {
    rows: number;
    matched: number;
    sampleRows: number;
    full: number;
    filtered: number;
    method: string;
  };
};
