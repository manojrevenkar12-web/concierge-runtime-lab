// Pre-registered claims. Written after the dev run, committed and pushed before the held-out run,
// then checked against the held-out result exactly once. A claim is a comparison of two terms:
//   design.<name>.<field path>      a design summary value
//   cmp.<other>.<field>.<lo|point|hi> an interval from "runtime minus <other>"
// with an optional "* <number>" factor on either side.

import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { repoPath } from "../config.js";
import type { StudyResult } from "./study.js";

export interface Claim {
  id: string;
  text: string;
  check: string;
}

export interface ClaimResult extends Claim {
  holds: boolean;
  lhs: number;
  rhs: number;
}

export function loadClaims(): Claim[] {
  return (parse(readFileSync(repoPath("configs", "claims.yml"), "utf8")) as { claims: Claim[] }).claims;
}

function lookup(term: string, r: StudyResult): number {
  const [head, name, ...path] = term.split(".");
  let node: unknown;
  if (head === "design") node = r.designs.find((d) => d.name === name);
  else if (head === "cmp") node = r.comparisons.find((c) => c.b === name);
  else throw new Error(`unknown term ${term}`);
  if (node === undefined) throw new Error(`no ${head} ${name}`);
  for (const p of path) node = (node as Record<string, unknown>)[p];
  if (typeof node !== "number") throw new Error(`${term} is not a number`);
  return node;
}

function value(side: string, r: StudyResult): number {
  const m = side.trim().match(/^(.+?)(?:\s*\*\s*([0-9.]+))?$/);
  if (!m) throw new Error(`cannot read ${side}`);
  const base = m[1] as string;
  const factor = m[2] ? Number(m[2]) : 1;
  const v = /^-?[0-9.]+$/.test(base.trim()) ? Number(base) : lookup(base.trim(), r);
  return v * factor;
}

export function evaluate(claim: Claim, r: StudyResult): ClaimResult {
  const m = claim.check.match(/^(.+?)\s*(<=|>=|==|<|>)\s*(.+)$/);
  if (!m) throw new Error(`bad check in ${claim.id}`);
  const lhs = value(m[1] as string, r);
  const rhs = value(m[3] as string, r);
  const op = m[2];
  const holds =
    op === "<="
      ? lhs <= rhs
      : op === ">="
        ? lhs >= rhs
        : op === "=="
          ? lhs === rhs
          : op === "<"
            ? lhs < rhs
            : lhs > rhs;
  return { ...claim, holds, lhs, rhs };
}
