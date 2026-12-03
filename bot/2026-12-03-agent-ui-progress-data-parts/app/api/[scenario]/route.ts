import { postScenario } from '../../../lib/server';
import { scenarios, type Scenario } from '../../../lib/scenarios';

export const runtime = 'nodejs';

export async function POST(req: Request, context: { params: Promise<{ scenario: string }> }) {
  const { scenario } = await context.params;
  if (!scenarios.includes(scenario as Scenario)) return new Response('Unknown scenario', { status: 404 });
  return postScenario(req, scenario as Scenario);
}
