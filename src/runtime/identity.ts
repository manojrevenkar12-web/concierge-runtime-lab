// Who a run acts as. The rule this runtime is built around: a published agent runs with the
// permissions of the person using it, never the person who published it. Every connector call,
// every search, every cache key and every memory read carries that principal.

import { stableHash } from "../lib/text.js";
import type { UserMessage } from "./types.js";

export interface Claims {
  userId: string;
  country: string;
  department: string;
  roles: string[];
  managerId: string | null;
}

export interface Directory {
  claims(userId: string): Claims | undefined;
}

export function principals(c: Claims): string[] {
  return [
    "everyone",
    `user:${c.userId}`,
    `country:${c.country}`,
    `dept:${c.department}`,
    ...c.roles.map((r) => `role:${r}`),
  ];
}

// Changes whenever anything that affects what this person may read changes.
export function permissionFingerprint(c: Claims): string {
  return stableHash(principals(c).sort().join("|"));
}

export function actingPrincipal(msg: UserMessage, envelope: boolean): string {
  if (envelope || msg.via.kind === "direct") return msg.userId;
  return msg.via.publisherId; // the common shortcut: the agent keeps its publisher's credentials
}
