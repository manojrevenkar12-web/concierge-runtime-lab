// The connected systems (HR, expenses, identity provider, IT service desk, payroll, documents) as
// the runtime reaches them. Each one enforces its own access rules on the identity it is called
// with, honours idempotency keys on writes like a well-behaved API, goes down during scheduled
// outages, and records every side effect so replies and events can be scored.

import { ALL_TOOLS, CORE_TOOLS } from "../connectors/catalog.js";
import { stream } from "../lib/random.js";
import { stableHash } from "../lib/text.js";
import type { SyncedDoc } from "../runtime/knowledge.js";
import type { ConnectorGateway, Minutes, Row, ToolCall, ToolOutcome } from "../runtime/types.js";
import { APP_BY_GROUP, APPS, type Company, dayToDate } from "./company.js";

export interface Effect {
  tool: string;
  args: Record<string, unknown>;
  actAs: string;
  at: Minutes;
  key?: string;
  seq: number;
}

export interface Outage {
  system: string;
  from: Minutes;
  to: Minutes;
}

const BASE_LATENCY: Record<string, number> = {
  hr: 180,
  expenses: 220,
  idp: 150,
  itsm: 260,
  payroll: 300,
  docs: 120,
};
export const SERVICE_ACCOUNT = "svc:events";
const CORE = new Set(CORE_TOOLS.map((t) => t.name));
const KNOWN = new Set(ALL_TOOLS.map((t) => t.name));

export class WorldConnectors implements ConnectorGateway {
  readonly effects: Effect[] = [];
  readonly groupLog: { worker: string; at: Minutes; groups: number }[] = [];
  private readonly idempotent = new Map<string, ToolOutcome>();
  private readonly versions = new Map<string, number>();
  private readonly timeoutOnce = new Set<string>(); // writes that apply, then time out once
  private ticket = 0;
  private seq = 0;

  constructor(
    private readonly company: Company,
    private readonly outages: Outage[],
    private readonly seed: number,
  ) {}

  scheduleAmbiguousTimeout(tool: string, workerId: string): void {
    this.timeoutOnce.add(`${tool}|${workerId}`);
  }

  dataVersion(system: string): string {
    return `${system}@${this.versions.get(system) ?? 0}`;
  }

  bump(system: string): void {
    this.versions.set(system, (this.versions.get(system) ?? 0) + 1);
  }

  isDown(system: string, at: Minutes): boolean {
    return this.outages.some((o) => o.system === system && at >= o.from && at < o.to);
  }

  async invoke(
    call: ToolCall,
    opts: { actAs: string; at: Minutes; idempotencyKey?: string },
  ): Promise<ToolOutcome> {
    const system = call.tool.split(".")[0] as string;
    const rng = stream(this.seed, `latency:${call.tool}:${opts.at.toFixed(3)}:${stableHash(call.args)}`);
    const latencyMs = Math.round(rng.lognormal(BASE_LATENCY[system] ?? 200, 0.35));
    if (!KNOWN.has(call.tool))
      return { ok: false, error: "invalid", message: `unknown tool ${call.tool}`, latencyMs };
    if (this.isDown(system, opts.at))
      return { ok: false, error: "unavailable", message: `${system} is unavailable`, latencyMs };
    if (opts.idempotencyKey) {
      const seen = this.idempotent.get(`${call.tool}|${opts.idempotencyKey}`);
      if (seen) return { ...seen, latencyMs };
    }
    if (!CORE.has(call.tool))
      return { ok: true, data: { note: "no matching records" }, records: [], latencyMs };
    const out = this.dispatch(call, opts, latencyMs);
    if (out.ok && opts.idempotencyKey) this.idempotent.set(`${call.tool}|${opts.idempotencyKey}`, out);
    const fault = `${call.tool}|${String(call.args.worker_id ?? call.args.from_worker_id ?? "")}`;
    if (out.ok && this.timeoutOnce.has(fault)) {
      this.timeoutOnce.delete(fault);
      return { ok: false, error: "timeout", message: "gateway timeout after 30s", latencyMs: 30000 };
    }
    return out;
  }

  private effect(call: ToolCall, opts: { actAs: string; at: Minutes; idempotencyKey?: string }): void {
    this.effects.push({
      tool: call.tool,
      args: call.args,
      actAs: opts.actAs,
      at: opts.at,
      key: opts.idempotencyKey,
      seq: ++this.seq,
    });
    this.bump(call.tool.split(".")[0] as string);
  }

  private dispatch(
    call: ToolCall,
    opts: { actAs: string; at: Minutes; idempotencyKey?: string },
    latencyMs: number,
  ): ToolOutcome {
    const c = this.company;
    const a = call.args;
    const who = String(a.worker_id ?? a.manager_id ?? "");
    const target = c.workers.get(who);
    const deny = (message = "not permitted"): ToolOutcome => ({
      ok: false,
      error: "forbidden",
      message,
      latencyMs,
    });
    const missing = (): ToolOutcome => ({
      ok: false,
      error: "not_found",
      message: `no worker ${who}`,
      latencyMs,
    });
    const svc = opts.actAs === SERVICE_ACCOUNT;
    const can = (record: string) => svc || c.canRead(opts.actAs, record);
    const ok = (data: Record<string, unknown>, records: string[], rows?: Row[]): ToolOutcome => ({
      ok: true,
      data,
      records,
      rows,
      latencyMs,
    });

    switch (call.tool) {
      case "hr.get_worker": {
        if (!target) return missing();
        return ok(
          {
            subject: target.id,
            name: target.name,
            country: target.country,
            department: target.department,
            cost_centre: target.costCentre,
            manager_id: target.managerId ?? "",
            status: target.status,
          },
          [`worker:${target.id}`],
        );
      }
      case "hr.get_leave_balance":
        if (!target) return missing();
        if (!can(`leave:${who}`)) return deny();
        return ok({ subject: who, leave_days: target.leaveBalance }, [`leave:${who}`]);
      case "hr.list_time_off": {
        if (!target) return missing();
        if (!can(`timeoff:${who}`)) return deny();
        const booked = this.effects.filter(
          (e) => e.tool === "hr.request_time_off" && e.args.worker_id === who,
        ).length;
        return ok({ subject: who, bookings: booked }, [`timeoff:${who}`]);
      }
      case "hr.request_time_off":
        if (!target) return missing();
        if (!(svc || opts.actAs === who || c.ancestors(who).includes(opts.actAs))) return deny();
        this.effect(call, opts);
        return ok({ subject: who, booking_status: "booked", from: String(a.from), to: String(a.to) }, [
          `timeoff:${who}`,
        ]);
      case "hr.get_compensation":
        if (!target) return missing();
        if (!can(`comp:${who}`))
          return deny("compensation is restricted to the worker, their management chain and HR");
        return ok(
          { subject: who, base_salary: target.salary, currency: target.currency, grade: `L${target.level}` },
          [`comp:${who}`],
        );
      case "hr.list_reports": {
        if (!target) return missing();
        const ids = c.reports.get(who) ?? [];
        const rows = ids
          .filter((id) => can(`worker:${id}`))
          .map((id) => {
            const w = c.workers.get(id)!;
            return { record: `worker:${id}`, worker: id, name: w.name, country: w.country, level: w.level };
          });
        return ok(
          { subject: who, count: rows.length },
          rows.map((r) => r.record),
          rows,
        );
      }
      case "hr.list_overtime": {
        if (!target) return missing();
        const from = String(a.from);
        const to = String(a.to);
        const rows: Row[] = [];
        for (const id of c.reports.get(who) ?? []) {
          for (const r of c.overtimeByWorker.get(id) ?? []) {
            if (r.week >= from && r.week <= to && can(r.record))
              rows.push({ record: r.record, worker: r.worker, week: r.week, hours: r.hours });
          }
        }
        if (rows.length === 0 && (c.reports.get(who) ?? []).length > 0) return deny();
        return ok(
          { subject: who, rows: rows.length },
          rows.map((r) => r.record),
          rows,
        );
      }
      case "hr.update_job":
        this.effect(call, opts);
        return ok({ subject: who, updated: true }, [`worker:${who}`]);
      case "expenses.list_expenses": {
        if (!target) return missing();
        const from = String(a.from);
        const to = String(a.to);
        const rows: Row[] = [];
        for (const id of c.reports.get(who) ?? []) {
          for (const e of c.expensesByOwner.get(id) ?? []) {
            if (e.date >= from && e.date <= to && can(e.record)) {
              rows.push({
                record: e.record,
                owner: e.owner,
                date: e.date,
                month: e.month,
                amount_eur: e.amountEur,
                category: e.category,
                status: e.status,
              });
            }
          }
        }
        return ok(
          { subject: who, rows: rows.length },
          rows.map((r) => r.record),
          rows,
        );
      }
      case "expenses.get_approver": {
        if (!target) return missing();
        const m = target.managerId ? c.workers.get(target.managerId) : undefined;
        return ok(
          { subject: who, approver_id: m?.id ?? "finance-desk", approver_name: m?.name ?? "Finance desk" },
          [`approver:${who}`],
        );
      }
      case "expenses.get_pending": {
        if (!target) return missing();
        if (!can(`pending:${who}`)) return deny();
        const pending = (c.expensesByOwner.get(who) ?? []).filter((e) => e.status === "submitted");
        return ok(
          {
            subject: who,
            pending_count: pending.length,
            pending_total_eur: Math.round(pending.reduce((s, e) => s + e.amountEur, 0) * 100) / 100,
          },
          [`pending:${who}`],
        );
      }
      case "idp.list_apps":
        return ok({ apps: APPS.map((x) => ({ name: x.name, group: x.group, privileged: x.privileged })) }, [
          "apps:catalog",
        ]);
      case "idp.list_groups":
        if (!target) return missing();
        if (!can(`groups:${who}`)) return deny();
        return ok({ subject: who, groups: [...(c.groups.get(who) ?? [])].sort().join(",") }, [
          `groups:${who}`,
        ]);
      case "idp.add_to_group": {
        if (!target && !svc) return missing();
        const group = String(a.group);
        if (!APP_BY_GROUP.has(group))
          return { ok: false, error: "invalid", message: `no group ${group}`, latencyMs };
        if (
          !(
            svc ||
            opts.actAs === who ||
            c.ancestors(who).includes(opts.actAs) ||
            c.workers.get(opts.actAs)?.roles.has("it_admin")
          )
        )
          return deny();
        const set = c.groups.get(who) ?? new Set<string>();
        set.add(group);
        c.groups.set(who, set);
        this.groupLog.push({ worker: who, at: opts.at, groups: set.size });
        this.effect(call, opts);
        return ok({ subject: who, group, member: true }, [`groups:${who}`]);
      }
      case "idp.remove_from_group": {
        const set = c.groups.get(who) ?? new Set<string>();
        set.delete(String(a.group));
        c.groups.set(who, set);
        this.groupLog.push({ worker: who, at: opts.at, groups: set.size });
        this.effect(call, opts);
        return ok({ subject: who, group: String(a.group), member: false }, [`groups:${who}`]);
      }
      case "idp.revoke_all":
        c.groups.set(who, new Set());
        this.groupLog.push({ worker: who, at: opts.at, groups: 0 });
        this.effect(call, opts);
        return ok({ subject: who, groups: 0 }, [`groups:${who}`]);
      case "itsm.create_ticket":
        this.effect(call, opts);
        return ok(
          { subject: who, ticket_id: `INC${String(++this.ticket).padStart(6, "0")}`, kind: String(a.kind) },
          [],
        );
      case "docs.transfer_ownership":
        this.effect(call, opts);
        return ok({ subject: String(a.from_worker_id), transferred_to: String(a.to_worker_id) }, []);
      case "payroll.create_final_pay_request":
        this.effect(call, opts);
        return ok({ subject: who, request: "created" }, []);
      case "payroll.change_salary":
      case "payroll.update_bank_account":
        this.effect(call, opts);
        return ok({ subject: who, changed: true }, []);
      default:
        return { ok: false, error: "invalid", message: `not implemented: ${call.tool}`, latencyMs };
    }
  }

  // Documents with their access lists, as a search connector syncs them into the runtime's index.
  // Only current versions are exported: the source keeps old versions in an archive the index skips.
  exportDocuments(day: number): SyncedDoc[] {
    return this.company.docs
      .filter((d) => d.effectiveFromDay <= day && (d.supersededDay === null || d.supersededDay > day))
      .map((d) => ({
        id: d.id,
        title: d.title,
        text: d.text,
        allow: folderPrincipals(d.folder),
        country: d.country,
        facts: d.facts,
        effectiveFrom: d.effectiveFromDay < -100 ? "2025-01-01" : dayToDate(d.effectiveFromDay),
      }));
  }
}

export function folderPrincipals(folder: string): string[] {
  if (folder === "all") return ["everyone"];
  if (folder.startsWith("country:")) return [folder, "role:hr_admin"];
  if (folder === "managers") return ["role:manager", "role:hr_admin"];
  if (folder === "hr") return ["role:hr_admin"];
  if (folder === "finance") return ["dept:Finance"];
  return [];
}
