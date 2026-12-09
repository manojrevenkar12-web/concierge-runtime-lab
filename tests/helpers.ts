import { loadWorld } from "../src/config.js";
import { buildWorld } from "../src/lab/run.js";

export function smallWorld(limit = 400) {
  const cfg = loadWorld();
  const split = { ...cfg.splits.dev!, employees: 300, days: 14 };
  return buildWorld(split, cfg, limit);
}
