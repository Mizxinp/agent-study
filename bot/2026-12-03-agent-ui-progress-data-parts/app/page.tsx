import { randomUUID } from 'node:crypto';
import { scenarios, type Scenario } from '../lib/scenarios';
import { persistedHistory } from '../lib/server';
import { Lab } from './lab';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: {
  searchParams: Promise<{ scenario?: string; runId?: string }>;
}) {
  const params = await searchParams;
  const candidate = params.scenario as Scenario;
  const scenario = scenarios.includes(candidate) ? candidate : 'reconcile';
  const runId = params.runId ?? randomUUID();
  const history = persistedHistory(runId, scenario);

  return (
    <main>
      <h1>Agent 进度实验</h1>
      <nav aria-label="实验场景">
        {scenarios.map(name => <a key={name} href={'/?scenario=' + name} aria-current={name === scenario ? 'page' : undefined}>{name}</a>)}
      </nav>
      <Lab key={runId} scenario={scenario} runId={runId} history={history} />
    </main>
  );
}
