import { scenarios, type Scenario } from '../../../lib/scenarios';
import { postScenario } from '../../../lib/server';

export async function POST(req: Request, { params }: { params: Promise<{ scenario: string }> }) {
  const { scenario } = await params;
  if (!scenarios.includes(scenario as Scenario)) return new Response('Unknown scenario', { status: 404 });
  return postScenario(req, scenario as Scenario);
}
