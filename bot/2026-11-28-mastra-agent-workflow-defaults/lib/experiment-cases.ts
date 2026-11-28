import type { observeAgent } from './agent-probe';
import type { createApproval } from './approval';

export const agentCases = {
  H1a: { method: 'generate', limits: {}, steps: 5 },
  H1b: { method: 'stream', limits: {}, steps: 5 },
  H2a: { method: 'generate', limits: { stopAt: 8 }, steps: 8 },
  H2b: { method: 'generate', limits: { maxSteps: 6, stopAt: 3 }, steps: 3 },
  H2c: { method: 'generate', limits: { maxSteps: 4, stopAt: 10 }, steps: 4 },
  'H4-generate': { method: 'generate', limits: {}, steps: 5, durable: true },
  'H4-stream': { method: 'stream', limits: {}, steps: 5, durable: true },
} as const;

type AgentObservation = Awaited<ReturnType<typeof observeAgent>>;
type ApprovalRun = Awaited<ReturnType<typeof createApproval>>;
type ApprovalSnapshot = Awaited<ReturnType<ApprovalRun['start']>>;

export interface Observations {
  agent: Partial<Record<keyof typeof agentCases, AgentObservation | { error: string }>>;
  approval: Partial<Record<'before' | 'after', {
    started: ApprovalSnapshot;
    resumed: ApprovalSnapshot;
  }>>;
}

export const requestId = 'demo-approval';

export function validLoop(observation: AgentObservation, expectedSteps: number) {
  return observation.steps.length === expectedSteps
    && observation.steps.every(reason => reason === 'tool-calls')
    && observation.modelCalls === expectedSteps
    && observation.toolCalls.length === expectedSteps
    && observation.toolCalls.every((step, index) => step === index + 1)
    && observation.streamErrors.length === 0
    && observation.finishReason === 'tool-calls';
}
