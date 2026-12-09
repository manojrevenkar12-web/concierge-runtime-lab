// CI reproduces the dev study and compares it with the committed results/dev.json. Every headline
// number must match within a small tolerance; the simulation is deterministic, the tolerance only
// absorbs floating-point differences between machines.
import { readFileSync } from "node:fs";
import type { StudyResult } from "../src/lab/study.js";

const [committedPath, freshPath] = process.argv.slice(2) as [string, string];
const a = JSON.parse(readFileSync(committedPath, "utf8")) as StudyResult;
const b = JSON.parse(readFileSync(freshPath, "utf8")) as StudyResult;
const fields = [
  "resolution",
  "leaks",
  "unapproved",
  "confidentWrongPer1k",
  "costPerResolved",
  "p95LatencyMs",
  "analyticsAccuracy",
] as const;
let bad = 0;
for (const d of a.designs) {
  const e = b.designs.find((x) => x.name === d.name);
  if (!e) {
    console.log(`missing design ${d.name}`);
    bad++;
    continue;
  }
  for (const f of fields) {
    const x = d[f];
    const y = e[f];
    const tol = Math.max(1e-6, Math.abs(x) * 0.002);
    if (Math.abs(x - y) > tol) {
      console.log(`${d.name}.${f}: committed ${x}, reproduced ${y}`);
      bad++;
    }
  }
}
console.log(bad ? `${bad} differences` : `reproduced ${a.designs.length} designs`);
process.exit(bad ? 1 : 0);
