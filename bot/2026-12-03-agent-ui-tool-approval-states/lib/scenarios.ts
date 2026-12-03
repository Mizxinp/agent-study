export const scenarios = ['auto', 'race', 'stale', 'manual', 'resume', 'mixed', 'batch', 'outputs'] as const;
export type Scenario = typeof scenarios[number];

export const toolOutputs = {
  policyAllow: { ok: true }, policyDeny: { ok: true }, deleteAsset: { deleted: true },
  lookup: { found: true }, archiveAsset: { archived: true },
  zero: 0, bool: false, empty: '', object: { ok: true },
};

export const calls: Record<Scenario, (keyof typeof toolOutputs)[]> = {
  auto: ['policyAllow', 'policyDeny'], race: [], stale: ['deleteAsset'], manual: ['deleteAsset'],
  resume: ['deleteAsset'], mixed: ['lookup', 'deleteAsset'], batch: ['deleteAsset', 'archiveAsset'],
  outputs: ['zero', 'bool', 'empty', 'object'],
};

export const firstText = 'Run fixture';
