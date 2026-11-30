import { readFileSync, writeFileSync } from 'node:fs';
import { evaluate } from '../lib/evaluate';
import type { Observations } from '../lib/observations';

const observations: Observations = JSON.parse(readFileSync('results/observations.json', 'utf8'));
const hypotheses = evaluate(observations);
writeFileSync('results/summary.json', JSON.stringify({ transport: observations.transport, ...hypotheses }, null, 2) + '\n');
console.table(Object.entries(hypotheses).map(([hypothesis, { conclusion }]) => ({ hypothesis, conclusion })));
