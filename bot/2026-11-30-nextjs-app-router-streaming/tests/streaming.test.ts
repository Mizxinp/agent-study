import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { consumeStream, createUIMessageStreamResponse } from 'ai';
import { expect, test } from 'vitest';
import { evaluate } from '../lib/evaluate';
import type { Capture, Observations, Timeline } from '../lib/observations';
import { event, type Event } from '../lib/trace';
import { minimalUIStream } from '../lib/ui-stream';

async function capture<T>(run: () => T | Promise<T>): Promise<Capture<T>> {
  try {
    return { value: await run() };
  } catch (error) {
    return { error: String(error) };
  }
}

async function poll<T>(read: () => T | undefined, timeoutMs: number) {
  const deadline = performance.now() + timeoutMs;
  do {
    const result = read();
    if (result !== undefined) return result;
    await delay(20);
  } while (performance.now() < deadline);
}

async function stop(server: ChildProcess) {
  if (!server.pid || server.exitCode !== null || server.signalCode !== null) return false;
  const closed = new Promise<void>(resolve => server.once('close', () => resolve()));
  server.kill('SIGTERM');
  const stopped = await poll(() => server.exitCode !== null || server.signalCode !== null ? true : undefined, 2500);
  if (!stopped) process.kill(-server.pid, 'SIGKILL');
  await closed;
  return stopped === true && server.exitCode === 0;
}

function readTrace(dir: string, id: string): Event[] {
  try {
    return readFileSync(join(dir, id + '.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map(line => JSON.parse(line) as Event);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function readTimeline(response: Response) {
  const client: Event[] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      client.push(event('body-eof'));
      return client;
    }
    client.push(event('chunk', decoder.decode(value, { stream: true })));
  }
}

test('capture HTTP streaming, SDK tee and disconnect, and Next after timing', async () => {
  const headersDirect = await capture(async () => {
    const response = createUIMessageStreamResponse({ stream: minimalUIStream() });
    expect(await response.text()).toContain('data: [DONE]');
    return Object.fromEntries(response.headers);
  });

  const tee = await capture(async () => {
    const timeline: Event[] = [];
    let consumed: Promise<void> | undefined;
    const response = createUIMessageStreamResponse({
      stream: minimalUIStream(),
      consumeSseStream({ stream }) {
        timeline.push(event('consume-start'));
        consumed = (async () => {
          await Promise.all([consumeStream({ stream }), delay(200)]);
          timeline.push(event('consume-end'));
        })();
        return consumed;
      },
    });
    timeline.push(event('response-return'));
    const reader = response.body!.getReader();
    const first = await reader.read();
    timeline.push(event('first-readable'));
    expect(first.done).toBe(false);
    while (!(await reader.read()).done) {
      // Drain the HTTP branch independently of the delayed consumer.
    }
    await consumed;
    return timeline;
  });

  mkdirSync('.data', { recursive: true });
  const dir = mkdtempSync(resolve('.data', 'run-'));
  let output = '';
  const server = spawn(process.execPath, [
    'node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', '0',
  ], {
    detached: true,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', NEXT_EXIT_TIMEOUT_MS: '2000', STREAM_TRACE_DIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.on('error', error => { output += String(error); });
  server.stdout.on('data', chunk => { output += chunk; });
  server.stderr.on('data', chunk => { output += chunk; });

  try {
    const endpoint = await capture(async () => {
      const address = await poll(() => output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], 12_000);
      if (!address) throw new Error('Next dev did not announce a port: ' + output.trim());
      const url = (mode: string) => address + '/api/stream?mode=' + mode + '&id=' + mode;
      // Warm the route before timing requests.
      const ready = await fetch(url('ready'), { signal: AbortSignal.timeout(15_000) });
      expect(ready.status).toBe(204);
      return url;
    });
    const request = async (mode: string, signal = AbortSignal.timeout(5000)) => {
      if ('error' in endpoint) throw new Error(endpoint.error);
      const response = await fetch(endpoint.value(mode), { signal });
      expect(response.status).toBe(200);
      expect(response.body).not.toBeNull();
      return response;
    };
    const headersHttp = await capture(async () => {
      const response = await request('headers');
      expect(await response.text()).toContain('data: [DONE]');
      return Object.fromEntries(response.headers);
    });
    const disconnect = (mode: 'cancel' | 'drain') => capture<Timeline>(async () => {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
      const client: Event[] = [];
      try {
        const response = await request(mode, signal);
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let received = '';
        while (!received.split('\n\n').slice(0, -1).some(frame => frame.includes('"type":"text-delta"'))) {
          const { done, value } = await reader.read();
          expect(done, 'HTTP stream ended before the first text-delta').toBe(false);
          received += decoder.decode(value, { stream: true });
        }
        client.push(event('text-delta'));
        client.push(event('client-abort'));
        controller.abort();
        await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' });
        await poll(() => {
          const trace = readTrace(dir, mode);
          return ['on-end', 'request-signal-abort', 'stream-text-on-abort']
            .every(name => trace.some(e => e.name === name)) ? trace : undefined;
        }, 1500);
      } finally {
        controller.abort();
      }
      return { client, server: readTrace(dir, mode) };
    });

    const disconnectA = await disconnect('cancel');
    const disconnectB = await disconnect('drain');
    const stream = await capture(async () => {
      const client = await readTimeline(await request('timeline'));
      expect(client.filter(e => e.name === 'chunk').map(e => e.data).join('')).toBe('first\nlast\n');
      // Start graceful shutdown at EOF, while the registered task is still pending.
      client.push(event('shutdown-request'));
      const gracefulExit = await stop(server);
      client.push(event(gracefulExit ? 'server-exit' : 'shutdown-failed',
        'code=' + server.exitCode + ', signal=' + server.signalCode));
      return { client, server: readTrace(dir, 'timeline') };
    });
    const observations: Observations = {
      transport: 'next dev, Node.js, loopback HTTP',
      stream, headersDirect, headersHttp, tee, disconnectA, disconnectB,
    };
    writeFileSync('results/observations.json', JSON.stringify(observations, null, 2) + '\n');
    for (const [id, result] of Object.entries(evaluate(observations))) {
      // Keep failed or unavailable hypotheses reproducible in the artifacts.
      const assertion = await capture(() => expect(result.conclusion, id).toBe('支持'));
      if ('error' in assertion) console.warn(id, result.conclusion, result.checks, result.errors ?? []);
    }
  } finally {
    await stop(server);
    rmSync(dir, { recursive: true, force: true });
  }
}, 55_000);
