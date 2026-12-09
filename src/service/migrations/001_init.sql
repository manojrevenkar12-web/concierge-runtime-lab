-- Event-agent ledger: what was seen, in which order, and which steps already ran.
create table if not exists event_inbox (
  event_id   text primary key,
  worker_id  text not null,
  version    integer not null,
  seen_at    timestamptz not null default now()
);
create table if not exists worker_versions (
  worker_id  text primary key,
  version    integer not null
);
create table if not exists event_steps (
  step_key   text primary key,
  done_at    timestamptz not null default now()
);
create table if not exists event_hold (
  event_id   text primary key,
  worker_id  text not null,
  version    integer not null,
  payload    jsonb not null,
  since_min  double precision not null
);
create index if not exists event_hold_worker on event_hold (worker_id, version);
-- Approvals created when a chat action needs a person.
create table if not exists approvals (
  id           text primary key,
  message_id   text not null,
  tool         text not null,
  args         jsonb not null,
  requested_by text not null,
  status       text not null default 'pending',
  created_at   timestamptz not null default now()
);
