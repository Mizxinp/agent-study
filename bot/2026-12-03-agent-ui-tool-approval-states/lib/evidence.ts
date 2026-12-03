import { z } from 'zod';

export const states = [
  'input-streaming', 'input-available', 'approval-requested', 'approval-responded',
  'output-available', 'output-error', 'output-denied',
] as const;
const sample = z.object({
  name: z.string(), state: z.enum(states), automatic: z.boolean().optional(),
  approved: z.boolean().optional(), reason: z.string().optional(), signature: z.boolean(),
  output: z.json().optional(),
});
const commits = z.array(z.object({
  status: z.enum(['ready', 'error', 'submitted', 'streaming']), tools: z.array(sample),
  error: z.string().optional(),
})).min(2);

const prompt = z.array(z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]),
})).min(1);
const request = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  parts: z.array(z.looseObject({ type: z.string() })),
});
export const eventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('request'), bytes: z.number().positive(), trigger: z.string().nullable(), messages: z.array(request).min(1) }),
  z.object({ event: z.literal('converted'), prompt }),
  z.object({ event: z.literal('prompt'), prompt }),
  z.object({ event: z.literal('execute'), name: z.string(), count: z.number().int().positive() }),
  z.object({ event: z.literal('end'), counts: z.record(z.string(), z.number().int().nonnegative()) }),
  z.object({ event: z.literal('error'), name: z.string(), message: z.string() }),
  z.object({ event: z.literal('fixture'), model: z.literal(false) }),
]).and(z.object({ requestId: z.uuid(), scenario: z.string() }));

export const caseNames = ['auto', 'auto50', 'race', 'stale', 'manual', 'resume', 'mixed', 'batch', 'outputs'] as const;
export type CaseName = typeof caseNames[number];
export const evidenceSchema = z.object({
  runId: z.uuid(), commits, server: z.array(eventSchema).min(2),
  checkpoints: z.record(z.string(), z.number().int().nonnegative()),
  dom: z.record(z.string(), z.boolean()),
});

export const wireChunk = z.looseObject({
  type: z.string(), approvalId: z.string().optional(), toolCallId: z.string().optional(),
}).refine(part => part.type !== "tool-approval-request" || Boolean(part.approvalId && part.toolCallId))
  .refine(part => part.type !== "tool-approval-response" || Boolean(part.approvalId));

export const evidenceFile = z.object({
  browser: z.string().min(1), method: z.literal('Playwright Chromium headless shell + next start'),
  typecheck: z.literal(0), declaredStates: z.array(z.string()).min(1),
  wireRun: z.object({ runId: z.uuid(), server: z.array(eventSchema).min(2) }),
  cases: z.record(z.enum(caseNames), evidenceSchema),
  wire: z.array(wireChunk).min(1),
});

export type Evidence = z.infer<typeof evidenceSchema>;
export type EvidenceFile = z.infer<typeof evidenceFile>;

export function requests(evidence: Evidence) {
  const { server } = evidence;
  return server.filter(row => row.event === 'request').map(request => {
    const events = server.filter(event => event.requestId === request.requestId);
    const ends = events.filter(row => row.event === 'end');
    if (ends.length !== 1) throw new Error('缺少唯一的请求结束记录');
    return {
      request, counts: ends[0].counts,
      converted: events.find(row => row.event === 'converted')?.prompt,
      prompts: events.filter(row => row.event === 'prompt').map(row => row.prompt),
      errors: events.filter(row => row.event === 'error').map(row => row.name),
    };
  });
}

export function shape(prompt: { content: string | { type: string; toolName?: unknown }[] }[] | undefined) {
  const parts = (prompt ?? []).flatMap(({ content }) => typeof content === 'string' ? [] : content);
  return {
    calls: parts.filter(p => p.type === 'tool-call' && p.toolName === 'deleteAsset').length,
    requests: parts.filter(p => p.type === 'tool-approval-request').length,
    responses: parts.filter(p => p.type === 'tool-approval-response').length,
    results: parts.filter(p => p.type === 'tool-result' && p.toolName === 'deleteAsset').length,
  };
}

export function adjacency(wire: EvidenceFile['wire']) {
  return wire.flatMap((chunk, requestIndex) => {
    if (chunk.type !== 'tool-approval-request') return [];
    const responseIndex = wire.findIndex((part, index) =>
      index > requestIndex && part.type === 'tool-approval-response' && part.approvalId === chunk.approvalId);
    return [{ call: chunk.toolCallId, gap: responseIndex < 0 ? null : responseIndex - requestIndex - 1 }];
  });
}
