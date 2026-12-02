import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { POST } from '../app/api/object/route';
import { evaluate } from '../lib/evaluate';
import { saveObservations, type Evidence } from '../lib/observations';
import { readLog } from '../lib/server-log';

// This test checks the wire format. Browser tests retain the model's chunk pacing.
vi.mock('node:timers/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:timers/promises')>(),
  setTimeout: async () => {},
}));

test('H5 wire formats from the actual object route', async () => {
  const runId = randomUUID();
  const start = performance.now();
  const evidence: Evidence = { method: 'Node direct POST', runId, elapsedMs: 0, server: [], wire: [] };
  try {
    for (const scenario of ['H5 choice result', 'H5 array']) {
      const request = new Request('http://127.0.0.1/api/object', {
        method: 'POST',
        headers: { 'x-run-id': runId, 'x-scenario': scenario },
        body: JSON.stringify({ label: 'node' }),
        signal: AbortSignal.timeout(2200),
      });
      const response = await POST(request);
      const text = await response.text();
      request.signal.throwIfAborted();
      evidence.wire!.push({ status: response.status, text });
    }
  } catch (error) {
    evidence.failure = String(error);
    evidence.timedOut = /timeout|timed out/i.test(evidence.failure);
  } finally {
    evidence.server = readLog(runId);
    evidence.elapsedMs = Math.round(performance.now() - start);
    saveObservations('node', { 'H5 wire Node': evidence });
  }
  expect(evaluate('H5 wire Node', { 'H5 wire Node': evidence }).conclusion).toBe('支持');
}, 5000);
