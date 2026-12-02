export const choices = ['red', 'blue'] as const;

export function chatPlan(scenario: string) {
  const count = scenario.startsWith('H1') ? 20 : scenario.startsWith('H2') ? 50 : 12;
  return {
    interval: scenario.startsWith('H1') ? 95 : scenario.startsWith('H2') ? 20 : 85,
    chunks: Array.from({ length: count }, (_, index) => `[${index.toString().padStart(2, '0')}]`),
  };
}

export const scenarios = [
  'H1a', 'H1b', 'H2 plain', 'H2 throttle', 'H2 shared',
  'H3a', 'H3b', 'H3c', 'H3d HTTP', 'H3d ready', 'H3e replay', 'H3e append',
  'H4a', 'H4b overlap', 'H4b stop', 'H4c', 'H4d',
  'H5 choice enum', 'H5 choice result', 'H5 array', 'H6a', 'H6b',
] as const;
export type Scenario = typeof scenarios[number];
