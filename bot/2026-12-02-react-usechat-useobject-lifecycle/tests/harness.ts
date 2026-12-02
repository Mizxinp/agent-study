import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export async function until<T>(check: () => T | undefined, ms = 2200) {
  const deadline = performance.now() + ms;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    if (performance.now() >= deadline) break;
    await delay(15);
  }
  throw new Error('Timed out after ' + ms + ' ms');
}

export async function nextServer(mode: 'dev' | 'start') {
  let log = '';
  const child = spawn(process.execPath, [
    'node_modules/next/dist/bin/next', mode, '--hostname', '127.0.0.1', '--port', '0',
  ], {
    detached: true,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', data => { log += data; });
  child.stderr.on('data', data => { log += data; });
  child.on('error', error => { log += String(error); });
  let closed = false;
  child.once('close', () => { closed = true; });

  function signal(name: NodeJS.Signals) {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
  async function stop() {
    signal('SIGTERM');
    try {
      await until(() => closed || undefined);
    } catch {
      signal('SIGKILL');
      await until(() => closed || undefined);
    }
  }

  try {
    const origin = await until(() => {
      if (closed) throw new Error(log);
      return log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    }, 12_000);
    const response = await fetch(origin, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error('Next startup HTTP ' + response.status);
    await response.text();
    return { origin, stop, log: () => log };
  } catch (error) {
    await stop();
    throw new Error(String(error) + '\n' + log);
  }
}
