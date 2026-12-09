// Identity claims as the company's identity provider issues them in a sign-in token.
import type { Claims, Directory } from "../runtime/identity.js";
import type { Company } from "./company.js";

export class WorldDirectory implements Directory {
  constructor(private readonly company: Company) {}

  claims(userId: string): Claims | undefined {
    const w = this.company.workers.get(userId);
    if (!w) return undefined;
    return {
      userId,
      country: w.country,
      department: w.department,
      roles: [...w.roles],
      managerId: w.managerId,
    };
  }
}
