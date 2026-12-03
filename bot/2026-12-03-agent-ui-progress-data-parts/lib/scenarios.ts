import type { UIMessage } from 'ai';
import { z } from 'zod';

export const scenarios = [
  'reconcile', 'transient', 'unthrottled', 'throttled', 'invalid-progress', 'invalid-notice',
  'late', 'weather', 'default-prompt', 'converted-prompt', 'continuation', 'reasoning', 'persist',
] as const;
export type Scenario = typeof scenarios[number];

export const fixtureTiming = {
  progressUpdates: 50,
  progressIntervalMs: 10,
  throttleMs: 100,
  lateWriteMs: 300,
  reasoningDeltas: [15, 8],
  reasoningDeltaMs: 100,
  reasoningSampleMs: 100,
  serverToolMs: 500,
  expectedCloseMs: 1000,
  closeToleranceMs: 300,
} as const;

export const runIdPattern = /^[a-zA-Z0-9-]{1,80}$/;
export const schemas = {
  progress: z.object({ step: z.number() }),
  notice: z.object({ text: z.string() }),
};
export const prefix = '校验前的文本';
export const suffix = '校验后的文本';

export function summarize(messages: UIMessage[]) {
  return messages.map(({ id, role, parts }) => ({
    id, role, parts: parts.map(part => ({
      type: part.type,
      id: 'id' in part ? part.id : 'toolCallId' in part ? part.toolCallId : undefined,
      state: 'state' in part ? part.state : undefined,
      data: 'data' in part ? part.data : undefined,
      text: 'text' in part ? part.text : undefined,
    })),
  }));
}
