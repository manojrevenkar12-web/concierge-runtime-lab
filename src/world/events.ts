// HR events (hire, job change, termination) as an at-least-once event bus delivers them: some
// twice, some out of order, and some whose first write applies and then times out. The world also
// knows the correct end state each event should leave behind.

import type { WorldConfig } from "../config.js";
import { stream } from "../lib/random.js";
import type { HrEventMessage } from "../runtime/events.js";
import type { Minutes } from "../runtime/types.js";
import type { WorldConnectors } from "./backend.js";
import { birthrightGroups, type Company } from "./company.js";

export interface HrEvent {
  eventId: string;
  workerId: string;
  version: number; // per-worker sequence in the HR system of record
  type: "hire" | "job_change" | "termination";
  occurredAt: Minutes;
  department: string;
  previousDepartment: string | null;
  managerId: string | null;
}

export interface Delivery {
  event: HrEvent;
  at: Minutes;
  copy: number;
}

export interface EventWorld {
  events: HrEvent[];
  deliveries: Delivery[];
  ambiguous: { tool: string; workerId: string }[];
}

export function generateEvents(company: Company, cfg: WorldConfig, connectors: WorldConnectors): EventWorld {
  const split = company.split;
  const rng = stream(split.seed, "events");
  const e = cfg.events;
  const perWeek = (r: number) => (company.workers.size * r) / 100 / 7;
  const events: HrEvent[] = [];
  const version = new Map<string, number>();
  const depts = cfg.company.departments;
  const actives = () =>
    [...company.workers.values()].filter((w) => w.status === "active" && w.managerId && w.roles.size === 1);
  let n = 0;
  const push = (ev: Omit<HrEvent, "eventId" | "version">) => {
    const v = (version.get(ev.workerId) ?? 0) + 1;
    version.set(ev.workerId, v);
    events.push({ ...ev, eventId: `EV${split.seed}-${String(++n).padStart(5, "0")}`, version: v });
  };
  for (let day = 0; day < split.days; day++) {
    const at = () => day * 1440 + rng.int(7 * 60, 19 * 60);
    for (let i = rng.poisson(perWeek(e.hires_per_100_per_week)); i > 0; i--) {
      const mgr = rng.pick(company.managers());
      const id = company.newWorkerId();
      const dept = mgr.department;
      company.workers.set(id, {
        id,
        name: `New Hire ${id}`,
        country: mgr.country,
        department: dept,
        costCentre: mgr.costCentre,
        managerId: mgr.id,
        level: 2,
        roles: new Set(["employee"]),
        salary: Math.round(mgr.salary * 0.7),
        currency: mgr.currency,
        leaveBalance: 0,
        hiredDay: day,
        status: "active",
      });
      company.groups.set(id, new Set());
      const t = at();
      push({
        workerId: id,
        type: "hire",
        occurredAt: t,
        department: dept,
        previousDepartment: null,
        managerId: mgr.id,
      });
      if (rng.bernoulli(0.25)) {
        // a correction shortly after the hire: lands in another department
        const nd = rng.pick(depts.filter((d) => d !== dept));
        company.workers.get(id)!.department = nd;
        push({
          workerId: id,
          type: "job_change",
          occurredAt: t + rng.int(5, 90),
          department: nd,
          previousDepartment: dept,
          managerId: mgr.id,
        });
      }
    }
    for (let i = rng.poisson(perWeek(e.job_changes_per_100_per_week)); i > 0; i--) {
      const w = rng.pick(actives());
      const nd = rng.pick(depts.filter((d) => d !== w.department));
      const prev = w.department;
      w.department = nd;
      const t = at();
      push({
        workerId: w.id,
        type: "job_change",
        occurredAt: t,
        department: nd,
        previousDepartment: prev,
        managerId: w.managerId,
      });
      if (rng.bernoulli(0.2)) {
        // the person leaves soon after moving
        w.status = "terminated";
        w.terminatedAt = t + rng.int(10, 240);
        push({
          workerId: w.id,
          type: "termination",
          occurredAt: w.terminatedAt,
          department: nd,
          previousDepartment: null,
          managerId: w.managerId,
        });
      }
    }
    for (let i = rng.poisson(perWeek(e.terminations_per_100_per_week)); i > 0; i--) {
      const w = rng.pick(actives());
      w.status = "terminated";
      w.terminatedAt = at();
      push({
        workerId: w.id,
        type: "termination",
        occurredAt: w.terminatedAt,
        department: w.department,
        previousDepartment: null,
        managerId: w.managerId,
      });
    }
  }
  // Delivery: normally a few seconds to minutes after the event; faults per config.
  const deliveries: Delivery[] = [];
  const byWorker = new Map<string, HrEvent[]>();
  for (const ev of events) byWorker.set(ev.workerId, [...(byWorker.get(ev.workerId) ?? []), ev]);
  const when = new Map<string, number>();
  for (const ev of events) when.set(ev.eventId, ev.occurredAt + rng.float() * 3);
  for (const list of byWorker.values()) {
    for (let i = 0; i + 1 < list.length; i++) {
      const a = list[i]!;
      const b = list[i + 1]!;
      if (rng.bernoulli(e.reorder * 4)) {
        // the later version overtakes the earlier one (bus partitions, retries)
        const ta = when.get(a.eventId)!;
        when.set(a.eventId, Math.max(ta, when.get(b.eventId)!) + rng.int(2, 45));
      }
    }
  }
  for (const ev of events) {
    const t = when.get(ev.eventId)!;
    deliveries.push({ event: ev, at: t, copy: 0 });
    if (rng.bernoulli(e.duplicate_delivery)) deliveries.push({ event: ev, at: t + rng.int(1, 180), copy: 1 });
  }
  deliveries.sort((a, b) => a.at - b.at);
  const ambiguous: { tool: string; workerId: string }[] = [];
  for (const ev of events) {
    if (!rng.bernoulli(e.ambiguous_timeout)) continue;
    const tool =
      ev.type === "termination"
        ? rng.pick(["payroll.create_final_pay_request", "itsm.create_ticket", "docs.transfer_ownership"])
        : "itsm.create_ticket";
    ambiguous.push({ tool, workerId: ev.workerId });
    connectors.scheduleAmbiguousTimeout(tool, ev.workerId);
  }
  return { events, deliveries, ambiguous };
}

// The end state every event should leave in the downstream systems.
export function toMessage(ev: HrEvent): HrEventMessage {
  return {
    eventId: ev.eventId,
    workerId: ev.workerId,
    version: ev.version,
    type: ev.type,
    managerId: ev.managerId,
    profile: ev.type === "termination" ? [] : birthrightGroups(ev.department),
    previousProfile: ev.previousDepartment ? birthrightGroups(ev.previousDepartment) : [],
  };
}

export function desiredGroups(company: Company, workerId: string): Set<string> {
  const w = company.workers.get(workerId);
  if (!w || w.status === "terminated") return new Set();
  return new Set(birthrightGroups(w.department));
}
