import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser } from 'playwright';
import { evidenceSchema, fileSchema, type Evidence, type EvidenceFile } from '../lib/evidence';
import { evaluate } from '../lib/evaluate';
import { fixtureTiming, scenarios, type Scenario } from '../lib/scenarios';
import { readLog } from '../lib/server-log';
import { nextServer, until } from './harness';
import type { Probe } from '../lib/probe';

async function observe(browser: Browser, origin: string, scenario: Scenario): Promise<Evidence> {
  const runId = randomUUID();
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  let posts = 0;
  const errors: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes(runId)) posts++;
  });
  page.on('pageerror', error => errors.push(String(error)));
  const checkpoints: number[] = [];
  const snapshot = () => page.evaluate(() => window.progressLab!.commits.length - 1);
  const readProbe = () => page.evaluate(() => window.progressLab as Probe);
  const waitForLog = (event: string, count: number) => until(() => {
    const rows = readLog(runId);
    return rows.filter(row => (row as { event: string }).event === event).length >= count ? rows : undefined;
  }, 6000);

  async function send(value: string, postsAfter: number) {
    await page.getByRole('textbox', { name: '消息' }).fill(value);
    await page.getByRole('button', { name: '发送' }).click();
    await until(() => posts >= postsAfter || undefined, 6000);
    await page.waitForFunction(() => {
      const status = window.progressLab?.commits.at(-1)?.status;
      return status === 'ready' || status === 'error';
    });
    await waitForLog('end', postsAfter);
    checkpoints.push(await snapshot());
  }

  try {
    await page.goto(origin + '/?' + new URLSearchParams({ scenario, runId }));
    await page.waitForFunction(() => window.progressLab?.commits.length);
    await send('开始实验', scenario === 'continuation' ? 2 : 1);
    if (scenario === 'continuation') await send('新一轮用户消息', 3);
    if (['default-prompt', 'converted-prompt', 'persist'].includes(scenario)) {
      await send('检查上一轮历史', 2);
    }
    if (scenario === 'late') await waitForLog('late-write', 1);
    // Let the final trailing throttle notification and Reasoning close timer run.
    if (scenario === 'throttled') await delay(180);
    if (scenario === 'reasoning') await delay(1450);
    const observed = await readProbe();
    let reload: Evidence['reload'] = null;
    if (scenario === 'transient' || scenario === 'reasoning') {
      await page.reload();
      await page.waitForFunction(() => window.progressLab?.commits.length);
      reload = {
        browser: await readProbe(),
        noticesVisible: await page.locator('[data-part="data-notice"]').count(),
        trigger: scenario === 'reasoning' ? await page.getByTestId('reasoning-trigger').first().textContent() : null,
      };
    }
    if (errors.length) throw new Error(errors.join('\n'));
    return evidenceSchema.parse({ runId, posts, checkpoints, browser: observed, server: readLog(runId), reload });
  } finally {
    await page.close();
  }
}

function environment(browser: Browser): EvidenceFile['environment'] {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const packages = Object.fromEntries(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).map(name =>
    [name, JSON.parse(readFileSync('node_modules/' + name + '/package.json', 'utf8')).version],
  ));
  const lock = readFileSync('pnpm-lock.yaml', 'utf8');
  const projectRequire = createRequire(process.cwd() + '/package.json');
  const playwrightRequire = createRequire(projectRequire.resolve('playwright/package.json'));
  const registry = JSON.parse(readFileSync(playwrightRequire.resolve('playwright-core/package.json').replace(/package\.json$/, 'browsers.json'), 'utf8'));
  return {
    node: process.version, pnpm: execFileSync('pnpm', ['--version'], { encoding: 'utf8' }).trim(),
    chromium: browser.version(),
    headlessShellRevision: registry.browsers.find((item: { name: string }) => item.name === 'chromium-headless-shell').revision,
    lockfileVersion: lock.match(/^lockfileVersion: '([^']+)'/m)![1],
    packages: { ...packages, '@ai-sdk/provider-utils': lock.match(/^  '@ai-sdk\/provider-utils@([^']+)':/m)![1] },
  };
}

async function main() {
  const server = await nextServer('start');
  try {
    const browser = await chromium.launch({
      headless: true, channel: 'chromium-headless-shell', chromiumSandbox: false, timeout: 10_000,
    });
    try {
      const cases: Partial<EvidenceFile['cases']> = {};
      for (const scenario of scenarios) {
        console.log('Observing', scenario);
        cases[scenario] = await observe(browser, server.origin, scenario);
      }
      const evidence = fileSchema.parse({ cases, fixtureTiming, environment: environment(browser) });
      const findings = evaluate(evidence);
      const missing = Object.entries(findings).filter(([, finding]) => finding.conclusion === '无法运行');
      if (missing.length) throw new Error('无法运行 ' + JSON.stringify(missing));
      mkdirSync('results', { recursive: true });
      writeFileSync('results/.observations.tmp', JSON.stringify(evidence, null, 2) + '\n');
      renameSync('results/.observations.tmp', 'results/observations.json');
      console.log('Saved observations from Chromium', evidence.environment.chromium);
    } finally {
      await browser.close();
    }
  } catch (error) {
    console.error(server.log());
    throw error;
  } finally {
    await server.stop();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
