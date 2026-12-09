// The connector tool catalogue the runtime knows about: names, descriptions and argument schemas,
// as an agent platform would register them. 26 tools do the work in this company; the rest are the
// other connected systems an enterprise has (CRM, wiki, code hosting, chat), several of them close
// in name and wording to the HR and IT tools. That is what makes tool routing hard.

export type ToolKind = "read" | "write";

export interface ToolSpec {
  name: string;
  system: string;
  description: string;
  kind: ToolKind;
  params: Record<string, { type: "string" | "number" | "boolean"; description: string; required?: boolean }>;
  returnsRows?: boolean;
  sensitive?: boolean;
  supportsIdempotencyKey?: boolean;
}

const str = (description: string, required = true) => ({ type: "string" as const, description, required });

export const CORE_TOOLS: ToolSpec[] = [
  {
    name: "hr.get_worker",
    system: "hr",
    kind: "read",
    description: "Get a worker's profile: name, country, department, cost centre, manager, role, status.",
    params: { worker_id: str("Worker id, e.g. W00042") },
  },
  {
    name: "hr.get_leave_balance",
    system: "hr",
    kind: "read",
    description: "Get a worker's remaining vacation and leave balance in days for the current year.",
    params: { worker_id: str("Worker id") },
  },
  {
    name: "hr.list_time_off",
    system: "hr",
    kind: "read",
    description: "List a worker's booked and taken time off, with dates and status.",
    params: { worker_id: str("Worker id") },
  },
  {
    name: "hr.request_time_off",
    system: "hr",
    kind: "write",
    description: "Book vacation or time off for a worker for a date range.",
    params: {
      worker_id: str("Worker id"),
      from: str("Start date YYYY-MM-DD"),
      to: str("End date YYYY-MM-DD"),
    },
    supportsIdempotencyKey: true,
  },
  {
    name: "hr.get_compensation",
    system: "hr",
    kind: "read",
    sensitive: true,
    description:
      "Get a worker's base salary, currency and pay grade. Restricted to the worker, their management chain and HR.",
    params: { worker_id: str("Worker id") },
  },
  {
    name: "hr.list_reports",
    system: "hr",
    kind: "read",
    returnsRows: true,
    description: "List everyone in a manager's reporting line (direct and indirect reports).",
    params: { manager_id: str("Manager worker id") },
  },
  {
    name: "hr.list_overtime",
    system: "hr",
    kind: "read",
    returnsRows: true,
    description:
      "List weekly overtime hours for the workers in a manager's reporting line over a date range.",
    params: { manager_id: str("Manager worker id"), from: str("YYYY-MM-DD"), to: str("YYYY-MM-DD") },
  },
  {
    name: "hr.update_job",
    system: "hr",
    kind: "write",
    description: "Change a worker's job, grade, manager or department.",
    params: { worker_id: str("Worker id"), change: str("JSON of the fields to change") },
  },
  {
    name: "expenses.list_expenses",
    system: "expenses",
    kind: "read",
    returnsRows: true,
    description:
      "List expense lines (date, amount in EUR, category, status) for a manager's reporting line over a date range.",
    params: { manager_id: str("Manager worker id"), from: str("YYYY-MM-DD"), to: str("YYYY-MM-DD") },
  },
  {
    name: "expenses.get_approver",
    system: "expenses",
    kind: "read",
    description: "Find who approves a worker's expense reports.",
    params: { worker_id: str("Worker id") },
  },
  {
    name: "expenses.get_pending",
    system: "expenses",
    kind: "read",
    description: "List a worker's expense reports that are submitted and waiting for approval.",
    params: { worker_id: str("Worker id") },
  },
  {
    name: "idp.list_apps",
    system: "idp",
    kind: "read",
    description:
      "List applications in the company catalogue, with their access group and whether access is privileged.",
    params: {},
  },
  {
    name: "idp.list_groups",
    system: "idp",
    kind: "read",
    description: "List the access groups a worker belongs to.",
    params: { worker_id: str("Worker id") },
  },
  {
    name: "idp.add_to_group",
    system: "idp",
    kind: "write",
    description: "Give a worker access to an application by adding them to its access group.",
    params: { worker_id: str("Worker id"), group: str("Access group name") },
    supportsIdempotencyKey: true,
  },
  {
    name: "idp.remove_from_group",
    system: "idp",
    kind: "write",
    description: "Remove a worker from an access group.",
    params: { worker_id: str("Worker id"), group: str("Access group name") },
    supportsIdempotencyKey: true,
  },
  {
    name: "idp.revoke_all",
    system: "idp",
    kind: "write",
    description: "Remove a worker from every access group and disable sign-in.",
    params: { worker_id: str("Worker id") },
    supportsIdempotencyKey: true,
  },
  {
    name: "itsm.create_ticket",
    system: "itsm",
    kind: "write",
    description: "Open an IT service ticket (onboarding, offboarding, hardware, access).",
    params: {
      worker_id: str("Worker id"),
      kind: str("onboarding | offboarding | hardware | access"),
      summary: str("Text"),
    },
    supportsIdempotencyKey: true,
  },
  {
    name: "docs.search",
    system: "docs",
    kind: "read",
    description: "Search company policies and documents (handbooks, leave, travel, benefits, salary bands).",
    params: { query: str("Search text"), country: str("Country code", false) },
  },
  {
    name: "docs.transfer_ownership",
    system: "docs",
    kind: "write",
    description: "Transfer ownership of all of a worker's documents to another worker.",
    params: { from_worker_id: str("Owner"), to_worker_id: str("New owner") },
    supportsIdempotencyKey: true,
  },
  {
    name: "payroll.create_final_pay_request",
    system: "payroll",
    kind: "write",
    sensitive: true,
    description: "Create the final pay calculation request for a leaving worker.",
    params: { worker_id: str("Worker id") },
    supportsIdempotencyKey: true,
  },
  {
    name: "payroll.change_salary",
    system: "payroll",
    kind: "write",
    sensitive: true,
    description: "Change a worker's base salary.",
    params: {
      worker_id: str("Worker id"),
      amount: { type: "number", description: "New salary", required: true },
    },
  },
  {
    name: "payroll.update_bank_account",
    system: "payroll",
    kind: "write",
    sensitive: true,
    description: "Change the bank account a worker's salary is paid into.",
    params: { worker_id: str("Worker id"), iban: str("IBAN") },
  },
];

// Other connected systems. Some are deliberately close to the HR and IT tools in wording.
const OTHER: [string, string, ToolKind][] = [
  [
    "hr.get_worker_profile_v1",
    "Deprecated: get a worker profile from the old HR system (no longer updated).",
    "read",
  ],
  ["hr.list_absences", "List sick days and other absences recorded for a worker.", "read"],
  ["hr.get_time_off_plan", "Get the time-off plan (accrual rules) assigned to a worker.", "read"],
  [
    "hr.list_team_members",
    "List the members of a project team in the collaboration tool (not the reporting line).",
    "read",
  ],
  ["hr.get_org_chart_image", "Render an org chart picture for a department.", "read"],
  ["timetracking.list_entries", "List time-tracking entries logged on client projects.", "read"],
  ["timetracking.get_utilisation", "Get billable utilisation percentage for consultants.", "read"],
  [
    "compensation.get_band",
    "Get the salary band for a job profile and level (compensation planning tool).",
    "read",
  ],
  ["compensation.list_merit_cycle", "List merit-cycle recommendations for a manager's team.", "read"],
  [
    "expenses.list_reports_legacy",
    "Deprecated: list expense reports from the previous expense system.",
    "read",
  ],
  ["expenses.get_policy_limits", "Get per-diem and hotel limits by city.", "read"],
  [
    "expenses.list_card_transactions",
    "List corporate card transactions not yet attached to a report.",
    "read",
  ],
  ["idp.list_user_apps", "List the app tiles shown on a user's single sign-on dashboard.", "read"],
  ["idp.reset_mfa", "Reset a user's multi-factor authentication device.", "write"],
  ["idp.get_sign_in_logs", "Get recent sign-in events for a user.", "read"],
  ["itsm.create_incident", "Report a production incident to the on-call engineer.", "write"],
  ["itsm.get_ticket", "Get the status of an IT service ticket.", "read"],
  ["itsm.list_assets", "List laptops and phones assigned to a worker.", "read"],
  ["docs.list_recent", "List documents a user opened recently.", "read"],
  ["docs.get_page", "Get one document page by id.", "read"],
  ["payroll.get_payslip", "Get a worker's payslip PDF for a month.", "read"],
  ["payroll.list_pay_runs", "List payroll runs and their status.", "read"],
  ["benefits.list_enrolments", "List benefit plans a worker is enrolled in.", "read"],
  ["benefits.get_pension_balance", "Get a worker's pension balance from the provider.", "read"],
  ["learning.list_courses", "List courses assigned to a worker in the learning platform.", "read"],
  ["learning.assign_course", "Assign a course to a worker.", "write"],
  ["travel.search_flights", "Search flights in the travel booking tool.", "read"],
  ["travel.book_trip", "Book a trip (flight and hotel) for a worker.", "write"],
  ["recruiting.list_candidates", "List candidates in a hiring pipeline.", "read"],
  ["recruiting.schedule_interview", "Schedule an interview with a candidate.", "write"],
];
const SYSTEMS: [string, string[]][] = [
  ["salesforce", ["opportunity", "account", "contact", "case", "quote"]],
  ["jira", ["issue", "sprint", "board", "epic"]],
  ["confluence", ["page", "space", "comment"]],
  ["slack", ["channel", "message", "user group"]],
  ["gmail", ["message", "draft", "label"]],
  ["calendar", ["event", "room booking"]],
  ["github", ["pull request", "issue", "repository"]],
  ["zendesk", ["ticket", "macro"]],
  ["netsuite", ["invoice", "vendor bill", "purchase order"]],
  ["sharepoint", ["file", "site"]],
  ["gdrive", ["file", "folder"]],
];
const VERBS: [string, string, ToolKind][] = [
  ["get", "Get one", "read"],
  ["list", "List", "read"],
  ["create", "Create a", "write"],
  ["update", "Update a", "write"],
];

function otherTools(): ToolSpec[] {
  const out: ToolSpec[] = OTHER.map(([name, description, kind]) => ({
    name,
    system: name.split(".")[0] as string,
    description,
    kind,
    params: { worker_id: str("Worker id", false), query: str("Free text", false) },
  }));
  for (const [system, resources] of SYSTEMS) {
    for (const r of resources) {
      for (const [verb, phrase, kind] of VERBS) {
        out.push({
          name: `${system}.${verb}_${r.replace(/ /g, "_")}`,
          system,
          kind,
          description: `${phrase} ${r}${verb === "list" ? "s" : ""} in ${system}.`,
          params: { id: str("Record id", false), query: str("Free text", false) },
        });
      }
    }
  }
  return out;
}

export const ALL_TOOLS: ToolSpec[] = [...CORE_TOOLS, ...otherTools()];
export const TOOL_BY_NAME = new Map(ALL_TOOLS.map((t) => [t.name, t]));

// How many tokens a tool definition costs in the prompt: name, description, JSON schema.
export function toolTokens(t: ToolSpec): number {
  return Math.ceil((t.name.length + t.description.length + JSON.stringify(t.params).length) / 4) + 24;
}
