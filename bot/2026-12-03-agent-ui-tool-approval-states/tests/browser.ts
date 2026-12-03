import { execFileSync } from "node:child_process";
import { declaredToolStates } from "../lib/declarations";
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser } from 'playwright';
import { caseNames, evidenceFile, evidenceSchema, type CaseName, type Evidence } from '../lib/evidence';
import { firstText } from '../lib/scenarios';
import { readLog } from '../lib/server-log';
import { fixturePost, readWire, user } from '../lib/wire';
import { nextServer, until } from './harness';

async function observe(browser: Browser, origin: string, name: CaseName): Promise<Evidence> {
  const runId = randomUUID();
  const scenario = name === 'auto50' ? 'auto' : name;
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  let posts = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes(runId)) posts++;
  });
  const dom: Evidence['dom'] = {};
  const checkpoints: Evidence['checkpoints'] = {};
  const action = (tool: string, label = 'Approve') => page.getByTestId(tool).getByRole('button', { name: label });
  const terminal = () => page.waitForFunction(() => {
    const status = window.approvalLab?.at(-1)?.status;
    return status === 'ready' || status === 'error';
  });
  const send = async (text: string) => {
    const next = posts + 1;
    await page.getByRole('textbox', { name: 'Message' }).fill(text);
    await page.getByRole('button', { name: 'Send' }).click();
    await until(() => posts >= next || undefined, 6000);
  };
  const waitForPosts = (count: number) => until(() => posts >= count || undefined, 6000);
  const waitState = (tool: string, state: string) => page.waitForFunction(({ tool, state }) =>
    window.approvalLab?.at(-1)?.tools.some(part => part.name === tool && part.state === state), { tool, state });
  const snapshot = () => page.evaluate(() => window.approvalLab!.length - 1);

  try {
    await page.goto(origin + '/?' + new URLSearchParams({ scenario, runId, throttle: name === 'auto50' ? '50' : '' }));
    await page.waitForFunction(() => window.approvalLab?.length);
    await send(firstText);
    if (name === 'race') {
      await waitState('raceTool', 'approval-requested');
      const reject = action('raceTool', 'Reject');
      dom.raceReject = await reject.isVisible();
      if (dom.raceReject) await reject.click({ timeout: 650 });
    }
    await terminal();
    checkpoints.first = await snapshot();
    if (name === 'stale') {
      await send('Second user turn, skip the pending approval');
      await terminal();
      checkpoints.second = await snapshot();
      dom.staleApprove = await action('deleteAsset').isVisible();
      if (dom.staleApprove) {
        await action('deleteAsset').click();
        await waitState('deleteAsset', 'approval-responded');
      }
      await delay(250);
      checkpoints.oldApproval = await snapshot();
      checkpoints.postsAfterOldApproval = posts;
      await send('Third user turn, after the old approval');
      await terminal();
    }
    if (['manual', 'resume', 'mixed', 'batch'].includes(name)) {
      await action('deleteAsset').click();
      if (name === 'resume' || name === 'mixed') {
        await waitForPosts(2);
        await terminal();
      } else {
        await waitState('deleteAsset', 'approval-responded');
        await delay(250);
        checkpoints.postsAfterFirstApproval = posts;
        checkpoints.firstApproval = await snapshot();
      }
      if (name === 'batch') {
        await action('archiveAsset').click();
        await waitForPosts(2);
        await terminal();
      }
    }
    if (name === 'outputs') {
      for (const tool of ['zero', 'bool', 'empty', 'object']) {
        const card = page.getByTestId(tool);
        await card.waitFor();
        dom[tool] = await card.getByRole('heading', { name: 'Result', exact: true }).count() > 0;
      }
    }
    const server = await until(() => {
      const log = readLog(runId);
      return log.filter(row => (row as { event: string }).event === 'end').length >= posts ? log : undefined;
    }, 6000);
    const commits = await page.evaluate(() => window.approvalLab);
    return evidenceSchema.parse({ runId, commits, server, dom, checkpoints });
  } finally {
    await page.close();
  }
}

async function main() {
  execFileSync("pnpm", ["exec", "tsc", "--noEmit"], { stdio: "inherit" });
  const server = await nextServer('start');
  try {
    const browser = await chromium.launch({ headless: true, chromiumSandbox: false, timeout: 10_000 });
    try {
      const cases: Partial<Record<CaseName, Evidence>> = {};
      for (const name of caseNames) {
        console.log('Observing', name);
        cases[name] = await observe(browser, server.origin, name);
      }
      const runId = randomUUID();
      const wire = await readWire(await fetch(fixturePost(
        server.origin + '/api/auto?runId=' + runId, [user('initial', firstText)],
      )));
      const evidence = evidenceFile.parse({
        browser: browser.version(), method: 'Playwright Chromium headless shell + next start', cases, wire,
        typecheck: 0, declaredStates: declaredToolStates(), wireRun: { runId, server: readLog(runId) },
      });
      mkdirSync('results', { recursive: true });
      writeFileSync('results/observations.json', JSON.stringify(evidence, null, 2) + '\n');
      console.log('Saved observations from Chromium', browser.version());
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
