import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';

export type RequestEvent = {
  id: string;
  method: string;
  scenario: string;
  at: number;
  event: 'start' | 'abort' | 'end' | 'model';
  status?: number;
  sent?: number;
  total?: number;
  text?: string;
  aborted?: boolean;
  reason?: string;
  schema?: unknown;
  label?: string;
};

function pathFor(runId: string) {
  if (!/^[a-zA-Z0-9-]+$/.test(runId)) throw new Error('Invalid runId');
  return '.data/' + runId + '.jsonl';
}

export function readLog(runId: string): RequestEvent[] {
  try {
    const lines = readFileSync(pathFor(runId), 'utf8').split('\n');
    const events: RequestEvent[] = [];
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line));
      } catch (error) {
        // An append may still be in progress on the unterminated last line.
        if (index !== lines.length - 1 || !(error instanceof SyntaxError)) throw error;
      }
    }
    return events;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export function observeRequest(req: Request, label?: string) {
  const { searchParams } = new URL(req.url);
  const runId = req.headers.get('x-run-id') ?? searchParams.get('runId') ?? 'manual';
  const scenario = req.headers.get('x-scenario') ?? searchParams.get('scenario') ?? 'manual';
  const file = pathFor(runId);
  mkdirSync('.data', { recursive: true });
  const id = randomUUID();
  function record(event: RequestEvent['event'], info: Partial<RequestEvent> = {}) {
    appendFileSync(file, JSON.stringify({ id, scenario, method: req.method, event, at: Date.now(), label, ...info }) + '\n');
  }
  const abort = () => record('abort');
  record('start');
  if (req.signal.aborted) abort();
  else req.signal.addEventListener('abort', abort, { once: true });
  let ended = false;
  return {
    runId, scenario, record,
    end(info: Partial<RequestEvent>) {
      if (ended) return;
      ended = true;
      record('end', { ...info, aborted: req.signal.aborted });
      req.signal.removeEventListener('abort', abort);
    },
  };
}
