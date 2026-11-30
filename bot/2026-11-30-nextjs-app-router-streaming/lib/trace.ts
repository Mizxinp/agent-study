import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export type End = {
  isAborted: boolean;
  isCancelled?: boolean;
  outcome: { status: string };
};

export type Event = {
  name: string;
  ms: number;
  data?: string | End;
};

// Node on this Linux host uses the same monotonic clock in both processes.
export const now = () => Number(process.hrtime.bigint() / 1_000n) / 1_000;

export function event(name: string, data?: Event['data']): Event {
  return { name, ms: now(), data };
}

export function traceFor(request: Request) {
  const dir = process.env.STREAM_TRACE_DIR;
  const id = new URL(request.url).searchParams.get('id');
  return (name: string, data?: Event['data']) => {
    if (dir && id && /^[a-z-]+$/.test(id)) {
      appendFileSync(join(dir, id + '.jsonl'), JSON.stringify(event(name, data)) + '\n');
    }
  };
}
