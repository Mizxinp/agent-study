import { z } from 'zod';
import { scenarios } from './scenarios';

const part = z.object({
  type: z.string(), id: z.string().optional(), state: z.string().optional(), data: z.unknown().optional(),
  text: z.string().optional(),
}).passthrough();
const message = z.object({
  id: z.string(), role: z.enum(['system', 'user', 'assistant']), parts: z.array(part),
}).passthrough();
const status = z.enum(['ready', 'submitted', 'streaming', 'error']);
const commit = z.object({
  ms: z.number(), status, messages: z.array(message), reasoningStreaming: z.boolean(),
});
const serverEvent = z.intersection(z.object({ requestId: z.string(), scenario: z.enum(scenarios) }).passthrough(), z.discriminatedUnion('event', [
  z.object({ event: z.literal('request'), bytes: z.number().positive(), messages: z.array(message) }),
  z.object({ event: z.literal('end'), responseMessage: message, history: z.array(message), isContinuation: z.boolean() }),
  z.object({
    event: z.literal('prompt'),
    prompt: z.array(z.object({ role: z.string(), content: z.union([z.string(), z.array(z.object({ type: z.string() }).passthrough())]) })),
  }),
  z.object({
    event: z.literal('converted'),
    messages: z.array(z.object({ role: z.string(), content: z.union([z.string(), z.array(z.object({ type: z.string() }).passthrough())]) })),
  }),
  z.object({ event: z.literal('fixture'), model: z.literal(false) }),
  z.object({ event: z.literal('late-write'), threw: z.boolean(), message: z.string().optional() }),
  z.object({ event: z.literal('wire'), chunk: part }),
  z.object({ event: z.literal('tool-start'), time: z.number() }),
  z.object({ event: z.literal('tool-end'), time: z.number() }),
  z.object({ event: z.literal('error'), message: z.string() }),
]));

const probe = z.object({
  commits: z.array(commit).min(1),
  data: z.array(part.extend({ ms: z.number(), transient: z.boolean().optional() })),
  errors: z.array(z.object({
    ms: z.number(), name: z.string(), message: z.string(), displayed: z.array(message),
  })),
  samples: z.array(z.object({
    ms: z.number(), isOpen: z.boolean().nullable(), trigger: z.string().nullable(),
    isStreaming: z.boolean(), states: z.array(z.string()),
  })),
});

export const evidenceSchema = z.object({
  runId: z.uuid(), posts: z.number().int().positive(), checkpoints: z.array(z.number().int().nonnegative()).min(1),
  browser: probe, server: z.array(serverEvent).min(1),
  reload: z.object({
    browser: probe, noticesVisible: z.number().int().nonnegative(), trigger: z.string().nullable(),
  }).nullable(),
});

export const fileSchema = z.object({
  environment: z.object({
    node: z.string(), pnpm: z.string(), chromium: z.string(), lockfileVersion: z.string(),
    headlessShellRevision: z.string(), packages: z.record(z.string(), z.string()),
  }),
  fixtureTiming: z.object({
    progressUpdates: z.number().int().positive(), progressIntervalMs: z.number().positive(),
    throttleMs: z.number().positive(), lateWriteMs: z.number().positive(),
    reasoningDeltas: z.tuple([z.number().int().positive(), z.number().int().positive()]),
    reasoningDeltaMs: z.number().positive(), reasoningSampleMs: z.number().positive(),
    serverToolMs: z.number().positive(), expectedCloseMs: z.number().positive(), closeToleranceMs: z.number().positive(),
  }),
  cases: z.record(z.enum(scenarios), evidenceSchema),
});
export type Evidence = z.infer<typeof evidenceSchema>;
export type EvidenceFile = z.infer<typeof fileSchema>;
export type Part = z.infer<typeof part>;
