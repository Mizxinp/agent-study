import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser } from 'playwright';
import { scenarios } from '../lib/fixtures';
import type { ChatSample, ObjectSample, Probe } from '../lib/browser-probe';
import { saveObservations, type CaseId, type Evidence, type Observations } from '../lib/observations';
import { readLog } from '../lib/server-log';
import { nextServer, until } from './harness';

const mode = process.argv[2] === 'dev' ? 'dev' : 'start';
const systemChrome = '/usr/bin/google-chrome';

async function launch() {
  const options = { timeout: 10_000, chromiumSandbox: false };
  try {
    return { browser: await chromium.launch(options), name: 'Playwright Chromium' };
  } catch (error) {
    if (!existsSync(systemChrome)) throw error;
    console.warn('Chromium launch failed, using system Chrome:', String(error));
    return {
      browser: await chromium.launch({ ...options, executablePath: systemChrome }),
      name: 'System Chrome',
    };
  }
}

async function run(browser: Browser, browserVersion: string, origin: string, id: CaseId): Promise<Evidence> {
  const runId = randomUUID();
  const scenario = id === 'H3c fixture' ? 'H3c' : id;
  const injectedDisconnect = id === 'H3c fixture' || id.startsWith('H3e');
  const query = new URLSearchParams({ runId });
  if (injectedDisconnect) query.set('disconnect', '1');
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(2200);
  page.setDefaultNavigationTimeout(mode === 'dev' ? 20_000 : 4000);
  const start = performance.now();
  const evidence: Evidence = {
    runId, browser: browserVersion, elapsedMs: 0, server: [],
    method: mode === 'dev' ? 'Playwright + next dev' : 'Playwright + next start',
  };
  const snapshot = (): Promise<Probe | undefined> => page.evaluate(() => window.lifecycleLab);
  const click = (testId: string) => page.getByTestId(testId).click();
  const chat = () => page.evaluate(() => window.lifecycleLab?.chat.a?.at(-1));
  const object = () => page.evaluate(() => window.lifecycleLab?.objects.a?.at(-1));
  const waitChat = async (condition: 'partial' | 'settled'): Promise<ChatSample> => {
    await page.waitForFunction(condition => {
      const last = window.lifecycleLab?.chat.a?.at(-1);
      return last && (condition === 'partial' ? last.status === 'streaming' && last.text.length >= 12
        : last.status === 'error' || (last.status === 'ready' && last.text.length > 0));
    }, condition);
    return (await chat())!;
  };
  const waitPartial = async (): Promise<ObjectSample> => {
    await page.waitForFunction(() => {
      const state = window.lifecycleLab?.objects.a?.at(-1);
      return state?.loading && state.object && Object.keys(state.object).length > 0;
    });
    return (await object())!;
  };
  const waitEnds = (count: number, method?: string) => until(() => {
    const ends = readLog(runId).filter(row => row.event === 'end' && (!method || row.method === method));
    return ends.length >= count ? ends : undefined;
  });
  async function visibility(value: 'hidden' | 'visible') {
    const count = await page.evaluate(value => {
      const count = window.lifecycleLab?.requests.filter(row => row.method === 'GET').length ?? 0;
      Object.defineProperty(document, 'visibilityState', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
      return count;
    }, value);
    if (value === 'visible') evidence.getAttemptsBeforeVisible = count;
    (evidence.visibility ??= []).push(value);
  }
  async function offline(value: boolean) {
    await context.setOffline(value);
    (evidence.offline ??= []).push(value);
    (evidence.navigatorOnline ??= []).push(await page.evaluate(() => navigator.onLine));
  }

  try {
    await page.goto(origin + '/lab/' + encodeURIComponent(scenario) + '/a?' + query, { waitUntil: 'domcontentloaded' });
    // Next's initial HTML can arrive before the client components are ready.
    await page.waitForFunction(() => {
      const state = window.lifecycleLab;
      return state?.chat.a?.length || state?.objects.a?.length;
    }, undefined, { timeout: 10_000 });
    if (id.startsWith('H1')) {
      await click('send');
      await waitChat('partial');
      // Read in the same browser task that initiates Next's Link navigation.
      evidence.before = await page.getByTestId('go-b').evaluate(link => {
        const before = window.lifecycleLab!.chat.a.at(-1)!;
        (link as HTMLAnchorElement).click();
        return before;
      });
      await page.getByTestId('page-b').waitFor();
      await page.waitForFunction(() => window.lifecycleLab?.lifecycle.includes('a:unmount'));
      await waitEnds(1, 'POST');
      await click('go-a');
      await page.waitForFunction(() => window.lifecycleLab?.lifecycle.filter(entry => entry === 'a:mount').length === 2);
    } else if (id.startsWith('H2')) {
      await click('send');
      if (id === 'H2 shared') {
        evidence.samples = await page.evaluate(async () => {
          const rows = [];
          for (let index = 0; index < 34; index++) {
            const { chat } = window.lifecycleLab!;
            rows.push({ at: performance.now(), a: chat.a.at(-1)!.text.length, b: chat.b.at(-1)!.text.length });
            await new Promise(resolve => setTimeout(resolve, 30));
          }
          return rows;
        });
      }
      await waitChat('settled');
      await waitEnds(1, 'POST');
    } else if (id === 'H3a' || id === 'H3b') {
      await waitEnds(1, 'GET');
      await delay(120);
    } else if (id.startsWith('H3')) {
      await waitEnds(1, 'GET');
      await click('send');
      if (id.startsWith('H3d')) {
        evidence.settled = await waitChat('settled');
        await visibility('hidden');
        await visibility('visible');
        await delay(350);
      } else {
        evidence.before = await waitChat('partial');
        await offline(true);
        await visibility('hidden');
        evidence.settled = await waitChat('settled');
        await offline(false);
        await visibility('visible');
        if (evidence.settled.status === 'error') {
          try {
            await page.waitForFunction(() => {
              const entries = window.lifecycleLab?.chat.a ?? [];
              return entries.at(-1)?.status === 'ready';
            });
          } catch (error) {
            if (!/timeout/i.test(String(error))) throw error;
            evidence.timedOut = true;
          }
        } else {
          await delay(350);
        }
      }
      await waitEnds(1, 'POST');
    } else if (id.startsWith('H4') || id.startsWith('H5')) {
      await click('first');
      if (['H4b overlap', 'H4b stop', 'H4d'].includes(id)) {
        await waitPartial();
        const action = id === 'H4b overlap' ? 'second' : id === 'H4b stop' ? 'replace' : 'stop';
        evidence.before = await page.getByTestId(action).evaluate(button => {
          const before = window.lifecycleLab!.objects.a.at(-1)!;
          (button as HTMLButtonElement).click();
          return before;
        });
      }
      await waitEnds(id.startsWith('H4b') ? 2 : 1, 'POST');
      await page.waitForFunction(() => window.lifecycleLab?.objects.a?.at(-1)?.loading === false);
      // Allow client callback delivery after server completion, including callbacks from superseded requests.
      await delay(120);
      if (id.startsWith('H5')) {
        evidence.wire = [await page.evaluate(async query => {
          const response = await fetch('/api/object?' + query, {
            method: 'POST', body: JSON.stringify({ label: 'raw' }), signal: AbortSignal.timeout(2200),
          });
          return { status: response.status, text: await response.text() };
        }, query.toString() + '&scenario=' + encodeURIComponent(scenario))];
      }
    } else if (id === 'H6a') {
      await page.waitForFunction(() => window.lifecycleLab?.lifecycle.includes('a:mount'));
      await click('go-b');
      await page.waitForFunction(() => window.lifecycleLab?.lifecycle.includes('a:unmount'));
    } else if (id === 'H6b') {
      await click('dispose');
      await page.waitForFunction(() => window.lifecycleLab?.disposed);
    }
  } catch (error) {
    evidence.failure = String(error);
    evidence.timedOut = /timeout|timed out/i.test(evidence.failure);
  } finally {
    try {
      evidence.probe = await snapshot();
    } finally {
      await context.close();
      evidence.server = readLog(runId);
      evidence.elapsedMs = Math.round(performance.now() - start);
    }
  }
  return evidence;
}

async function main() {
  const server = await nextServer(mode);
  try {
    if (mode === 'dev') {
      // Compile the page and GET handler before timing the StrictMode effects.
      const warmId = 'warm-' + randomUUID();
      const pageURL = server.origin + '/lab/H3b/a?runId=' + warmId;
      const streamURL = server.origin + '/api/chat/' + warmId + '/stream?runId=' + warmId;
      for (const url of [pageURL, streamURL]) {
        const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) throw new Error('Dev warmup HTTP ' + response.status + '\n' + server.log());
        await response.text();
      }
    }
    const { browser, name } = await launch();
    const rows: Observations = {};
    try {
      const cases: CaseId[] = mode === 'dev' ? ['H3b'] : [
        ...scenarios.filter(id => id !== 'H3b'), 'H3c fixture',
      ];
      for (const id of cases) {
        const browserVersion = name + ' ' + browser.version();
        let row = await run(browser, browserVersion, server.origin, id);
        if (row.timedOut) {
          const previousTimeout = {
            runId: row.runId, elapsedMs: row.elapsedMs,
            failure: row.failure ?? 'timed out waiting for final state',
          };
          console.warn(id, previousTimeout, 'retrying once with a new runId');
          row = await run(browser, browserVersion, server.origin, id);
          row.previousTimeout = previousTimeout;
        }
        rows[id] = row;
        console.log(id, row.elapsedMs + 'ms', row.failure ?? (row.timedOut ? 'timed out waiting for final state' : 'observed'));
      }
      saveObservations(mode, rows);
      if (Object.values(rows).some(row => row.failure || row.timedOut)) {
        console.error(server.log());
        process.exitCode = 1;
      }
    } finally {
      await browser.close();
    }
  } finally {
    await server.stop();
  }
}

void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
