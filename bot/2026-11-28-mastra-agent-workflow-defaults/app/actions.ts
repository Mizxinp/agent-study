'use server';

import { randomUUID } from 'node:crypto';
import { createApproval } from '../lib/approval';

type Approval = Awaited<ReturnType<typeof createApproval>>;
type State = Awaited<ReturnType<Approval['start']>> & { runId?: string; error?: string };
const pending = new Map<string, Approval>();

export async function advance(previous: State): Promise<State> {
  if (!previous.runId) {
    const run = await createApproval();
    const runId = randomUUID();
    const started = await run.start(runId);
    if (started.status === 'suspended') {
      pending.set(runId, run);
      setTimeout(() => pending.delete(runId), 10 * 60_000).unref();
      return { ...started, runId };
    }
    return started;
  }

  const run = pending.get(previous.runId);
  if (!run) return { ...previous, runId: undefined, error: '审批已结束或已过期，请重新发起。' };

  pending.delete(previous.runId);
  try {
    return await run.approve();
  } catch {
    return { ...previous, runId: undefined, error: '恢复失败，请重新发起。' };
  }
}
