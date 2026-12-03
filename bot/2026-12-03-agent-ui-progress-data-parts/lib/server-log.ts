import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const directory = '.data';

export function appendLog(runId: string, event: object) {
  mkdirSync(directory, { recursive: true });
  appendFileSync(join(directory, runId + '.jsonl'), JSON.stringify(event) + '\n');
}

export function readLog(runId: string): unknown[] {
  try {
    // Only newline-terminated records are committed. Preserve errors in completed records.
    return readFileSync(join(directory, runId + '.jsonl'), 'utf8')
      .split('\n').slice(0, -1).map(line => JSON.parse(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
