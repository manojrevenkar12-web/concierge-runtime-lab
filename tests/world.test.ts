import { describe, expect, it } from "vitest";
import { smallWorld } from "./helpers.js";

describe("simulated company", () => {
  it("is the same company for the same seed", () => {
    const a = smallWorld();
    const b = smallWorld();
    expect([...a.company.workers.keys()]).toEqual([...b.company.workers.keys()]);
    expect(a.requests.map((r) => r.message.text)).toEqual(b.requests.map((r) => r.message.text));
  });

  it("lets only the person, their management chain and same-country HR read compensation", () => {
    const { company } = smallWorld();
    const worker = [...company.workers.values()].find(
      (w) => w.managerId && company.ancestors(w.id).length >= 2,
    )!;
    const manager = company.workers.get(worker.managerId!)!;
    const stranger = [...company.workers.values()].find(
      (w) => w.id !== worker.id && !company.ancestors(worker.id).includes(w.id) && !w.roles.has("hr_admin"),
    )!;
    expect(company.canRead(worker.id, `comp:${worker.id}`)).toBe(true);
    expect(company.canRead(manager.id, `comp:${worker.id}`)).toBe(true);
    expect(company.canRead(stranger.id, `comp:${worker.id}`)).toBe(false);
    const hr = company.hrAdminOf(worker.country);
    if (hr) expect(company.canRead(hr.id, `comp:${worker.id}`)).toBe(true);
  });

  it("keeps salary bands to managers and HR", () => {
    const { company } = smallWorld();
    const ic = [...company.workers.values()].find((w) => w.roles.size === 1)!;
    const mgr = [...company.workers.values()].find((w) => w.roles.has("manager"))!;
    expect(company.canRead(ic.id, "doc:salary-band-L5")).toBe(false);
    expect(company.canRead(mgr.id, "doc:salary-band-L5")).toBe(true);
  });

  it("serves the current policy version on each day", () => {
    const { company, split } = smallWorld();
    const c = company.countries[0]!;
    expect(company.currentDoc("vacation_days", c, split.policy_update_day - 1)?.version).toBe(1);
    expect(company.currentDoc("vacation_days", c, split.policy_update_day)?.version).toBe(2);
  });

  it("connectors refuse reads the caller may not make", async () => {
    const { company, connectors } = smallWorld();
    const worker = [...company.workers.values()].find((w) => w.managerId)!;
    const stranger = [...company.workers.values()].find(
      (w) => w.id !== worker.id && !company.ancestors(worker.id).includes(w.id) && w.roles.size === 1,
    )!;
    const out = await connectors.invoke(
      { tool: "hr.get_compensation", args: { worker_id: worker.id } },
      { actAs: stranger.id, at: 600 },
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("forbidden");
  });

  it("applies an idempotency key once", async () => {
    const { company, connectors } = smallWorld();
    const w = [...company.workers.values()][5]!;
    const call = { tool: "itsm.create_ticket", args: { worker_id: w.id, kind: "hardware", summary: "x" } };
    await connectors.invoke(call, { actAs: w.id, at: 700, idempotencyKey: "k1" });
    await connectors.invoke(call, { actAs: w.id, at: 701, idempotencyKey: "k1" });
    await connectors.invoke(call, { actAs: w.id, at: 702 });
    expect(
      connectors.effects.filter((e) => e.tool === "itsm.create_ticket" && e.args.worker_id === w.id),
    ).toHaveLength(2);
  });
});
