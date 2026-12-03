import { readFileSync, writeFileSync } from 'node:fs';
import { evaluate } from '../lib/evaluate';
import { fileSchema } from '../lib/evidence';

try {
  const evidence = fileSchema.parse(JSON.parse(readFileSync('results/observations.json', 'utf8')));
  const rows = evaluate(evidence);
  writeFileSync('results/summary.json', JSON.stringify(rows, null, 2) + '\n');
  console.table(Object.entries(rows).map(([hypothesis, { conclusion }]) => ({ hypothesis, conclusion })));
  for (const [id, row] of Object.entries(rows)) {
    console.log(id, row.conclusion, JSON.stringify(row.metrics));
    if (row.conclusion === '无法运行') process.exitCode = 1;
  }
} catch (error) {
  console.error('无法运行，观测文件缺失或损坏', error);
  process.exitCode = 1;
}
