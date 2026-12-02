import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { scenarios } from './fixtures';

export const caseIds = [...scenarios, 'H3c fixture', 'H5 wire Node'] as const;
export type CaseId = typeof caseIds[number];

const chatSample = z.object({
  at: z.number(), status: z.enum(['ready', 'submitted', 'streaming', 'error']),
  text: z.string(), assistants: z.number(),
  error: z.object({ name: z.string(), message: z.string() }).optional(),
});
const objectSample = z.object({
  at: z.number(), object: z.unknown().optional(), loading: z.boolean(), error: z.string().optional(),
});
const probeSchema = z.object({
  chat: z.record(z.string(), z.array(chatSample)),
  objects: z.record(z.string(), z.array(objectSample)),
  finishes: z.array(z.object({ at: z.number(), object: z.unknown().optional(), error: z.string().optional() })),
  requests: z.array(z.object({
    at: z.number(), method: z.string(), abortedAt: z.number().optional(), error: z.string().optional(),
  })),
  lifecycle: z.array(z.string()),
  close: z.number(),
  disposed: z.boolean().optional(),
});
const requestEvent = z.object({
  id: z.string(), method: z.string(), scenario: z.string(), at: z.number(),
  event: z.enum(['start', 'end', 'abort', 'model']),
  status: z.number().optional(), sent: z.number().optional(), total: z.number().optional(),
  text: z.string().optional(), aborted: z.boolean().optional(), reason: z.string().optional(),
  schema: z.unknown().optional(), label: z.string().optional(),
});
const evidenceSchema = z.object({
  method: z.enum(['Playwright + next start', 'Playwright + next dev', 'Node direct POST']),
  runId: z.string(),
  elapsedMs: z.number().nonnegative(),
  browser: z.string().optional(),
  failure: z.string().optional(),
  timedOut: z.boolean().optional(),
  previousTimeout: z.object({
    runId: z.string(), elapsedMs: z.number().nonnegative(), failure: z.string(),
  }).optional(),
  probe: probeSchema.optional(),
  server: z.array(requestEvent),
  before: chatSample.or(objectSample).optional(),
  settled: chatSample.optional(),
  offline: z.array(z.boolean()).optional(),
  navigatorOnline: z.array(z.boolean()).optional(),
  visibility: z.array(z.string()).optional(),
  getAttemptsBeforeVisible: z.number().optional(),
  samples: z.array(z.object({ at: z.number(), a: z.number(), b: z.number() })).optional(),
  wire: z.array(z.object({ status: z.number(), text: z.string() })).optional(),
});

export type Evidence = z.infer<typeof evidenceSchema>;
export const observationSchema = z.partialRecord(z.enum(caseIds), evidenceSchema);
export type Observations = z.infer<typeof observationSchema>;

function writeAtomic(file: string, data: unknown) {
  const temporary = '.data/' + randomUUID() + '.json';
  writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n');
  renameSync(temporary, file);
}

export function saveObservations(source: 'start' | 'dev' | 'node', rows: Observations) {
  mkdirSync('.data', { recursive: true });
  mkdirSync('results', { recursive: true });
  writeAtomic('results/observations.' + source + '.json', rows);
  const merged: Observations = {};
  for (const name of ['start', 'dev', 'node']) {
    try {
      Object.assign(merged, observationSchema.parse(JSON.parse(readFileSync('results/observations.' + name + '.json', 'utf8'))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  writeAtomic('results/observations.json', merged);
}
