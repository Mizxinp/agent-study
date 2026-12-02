import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Chat } from '@ai-sdk/react';
import { DefaultChatTransport, type ChatInit, type UIMessage } from 'ai';
import { POST } from '../app/api/chat/route';
import type { Evidence } from '../lib/observations';
import { messagesView, readTrace, requestView, type ChatBody } from '../lib/trace';

export async function bounded<T>(promise: Promise<T>, ms = 2000) {
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      promise.then(value => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>(resolve => {
        timer = setTimeout(() => resolve({ timedOut: true }), ms);
      }),
    ]);
    return { ...outcome, elapsedMs: Math.round(performance.now() - start) };
  } finally {
    clearTimeout(timer);
  }
}

export async function until<T>(read: () => T | undefined, ms = 2000) {
  const deadline = performance.now() + ms;
  do {
    const result = read();
    if (result !== undefined) return result;
    await delay(5);
  } while (performance.now() < deadline);
  throw new Error('Timed out waiting for observation (' + ms + ' ms)');
}

export async function nextServer() {
  let log = '';
  const child = spawn(process.execPath, [
    'node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', '0',
  ], {
    detached: true,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', data => { log += data; });
  child.stderr.on('data', data => { log += data; });
  child.on('error', error => { log += String(error); });
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  const stop = async () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const signal = (name: NodeJS.Signals) => {
      try {
        process.kill(-child.pid!, name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    };
    signal('SIGTERM');
    if ((await bounded(closed)).timedOut) {
      signal('SIGKILL');
      if ((await bounded(closed)).timedOut) throw new Error('Next process did not close');
    }
  };

  const warmId = 'warm-' + randomUUID();
  try {
    const url = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], 12_000);
    const api = url + '/api/chat';
    const response = await fetch(api, {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runId: warmId, scenario: 'location', trigger: 'submit-message',
        messages: [{ id: 'warm', role: 'user', parts: [{ type: 'text', text: '预热' }] }],
      }),
    });
    if (!response.ok) throw new Error('Warmup HTTP ' + response.status);
    await response.text();
    return { api, stop };
  } catch (error) {
    await stop();
    throw new Error(String(error) + '\n' + log);
  } finally {
    rmSync('.data/' + warmId + '.jsonl', { force: true });
  }
}

export function client(
  evidence: Evidence, scenario: string, init: ChatInit<UIMessage> = {}, api?: string,
) {
  const runId = randomUUID();
  const requests = evidence.requests = [] as NonNullable<Evidence['requests']>;
  const statuses: NonNullable<Evidence['statuses']> = evidence.statuses = [{ at: Date.now(), status: 'ready' }];
  const finishes = evidence.finishes = [] as NonNullable<Evidence['finishes']>;
  const aborts = evidence.aborts = [] as NonNullable<Evidence['aborts']>;
  const snapshots = evidence.snapshots = {} as NonNullable<Evidence['snapshots']>;
  evidence.timings = {};
  evidence.facts = {};
  const cleanup = new AbortController();

  const chat = new Chat<UIMessage>({
    ...init,
    onFinish: event => {
      finishes.push({ at: Date.now(), messageId: event.message.id, isAbort: event.isAbort });
    },
    onError: error => { evidence.facts!.chatError = String(error); },
    transport: new DefaultChatTransport({
      api: api ?? 'http://127.0.0.1/api/chat',
      body: { runId, scenario },
      fetch: async (input, params) => {
        requests.push(requestView(JSON.parse(String(params?.body)) as ChatBody));
        const request = requests.length;
        const signal = params?.signal;
        signal?.addEventListener('abort', () => aborts.push({ at: Date.now(), request }), { once: true });
        const signals = [cleanup.signal, AbortSignal.timeout(2400)];
        if (signal) signals.push(signal);
        const options = { ...params, signal: AbortSignal.any(signals) };
        return api ? fetch(input, options) : POST(new Request(input, options));
      },
    }),
  });
  chat['~registerStatusCallback'](() => statuses.push({ at: Date.now(), status: chat.status }));
  return {
    chat,
    requests,
    snapshot(name: string) {
      return snapshots[name] = {
        at: Date.now(), status: chat.status, requests: requests.length,
        messages: messagesView(chat.messages), queue: messagesView(chat.experimental_queuedMessages),
      };
    },
    async measure<T>(name: string, promise: T | PromiseLike<T>) {
      const outcome = await bounded(Promise.resolve(promise));
      evidence.timings![name] = { elapsedMs: outcome.elapsedMs, timedOut: outcome.timedOut };
      return outcome;
    },
    async waitFinished(count: number) {
      const start = performance.now();
      while (performance.now() - start < 2000) {
        if (requests.length >= count && finishes.length >= requests.length &&
            (chat.status === 'ready' || chat.status === 'error')) break;
        await delay(5);
      }
      evidence.timings!.finish = {
        elapsedMs: Math.round(performance.now() - start),
        timedOut: finishes.length < count || finishes.length < requests.length,
      };
    },
    dispose() {
      evidence.server = readTrace(runId);
      cleanup.abort();
    },
  };
}
