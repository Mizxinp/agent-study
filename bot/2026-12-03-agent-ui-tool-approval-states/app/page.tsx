import { randomUUID } from "node:crypto";
import { scenarios, type Scenario } from '../lib/scenarios';
import { Lab } from './lab';

export default async function Page({ searchParams }: {
  searchParams: Promise<{ scenario?: string; runId?: string; throttle?: string }>;
}) {
  const { scenario, runId, throttle } = await searchParams;
  const selected = scenarios.find(name => name === scenario) ?? 'auto';
  return <>
    <h1>Tool approval lab</h1>
    <nav aria-label="Scenarios">{scenarios.map((name: Scenario) =>
      <a href={'?scenario=' + name} key={name}>{name}</a>)}</nav>
    <Lab scenario={selected} runId={runId ?? randomUUID()} throttle={throttle === '50' ? 50 : undefined} />
  </>;
}
