import { Mastra } from '@mastra/core';
import { InMemoryStore } from '@mastra/core/storage';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';

export async function createApproval(countAfterApproval = false) {
  const request = z.object({ requestId: z.string() });
  let counter = 0;
  const ledger: string[] = [];
  const snapshot = (status: string) => ({ status, counter, ledger: [...ledger] });
  const step = createStep({
    id: 'approval',
    inputSchema: request,
    outputSchema: request,
    resumeSchema: z.object({ approved: z.boolean() }),
    suspendSchema: z.object({}),
    execute: async ({ inputData, resumeData, suspend }) => {
      if (!countAfterApproval) counter++;
      if (!resumeData?.approved) return suspend({});
      if (countAfterApproval) counter++;
      ledger.push(inputData.requestId);
      return inputData;
    },
  });
  const workflow = createWorkflow({
    id: 'approval-workflow',
    inputSchema: request,
    outputSchema: request,
  }).then(step).commit();
  const mastra = new Mastra({
    workflows: { workflow },
    storage: new InMemoryStore(),
    logger: false,
  });
  const run = await mastra.getWorkflow('workflow').createRun();
  return {
    async start(requestId: string) {
      return snapshot((await run.start({ inputData: { requestId } })).status);
    },
    async approve() {
      return snapshot((await run.resume({ resumeData: { approved: true } })).status);
    },
  };
}
