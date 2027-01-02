import { PERMISSION_MODES } from "@chaeyn/classify-protocol";

const SHIPPED_MESSAGE_KINDS = ["user", "assistant", "step", "event", "card", "progress", "file"] as const;
const MESSAGE_KINDS = [...SHIPPED_MESSAGE_KINDS, "connect"] as const;

const SHIPPED_TURN_TRIGGERS = ["user", "worker", "bot", "routine", "retry"] as const;
const CONNECT_TURN_TRIGGERS = [...SHIPPED_TURN_TRIGGERS, "connect"] as const;
const WAKE_TURN_TRIGGERS = [...CONNECT_TURN_TRIGGERS, "wake"] as const;
const RESUME_TURN_TRIGGERS = [...WAKE_TURN_TRIGGERS, "resume"] as const;
const TURN_TRIGGERS = [...RESUME_TURN_TRIGGERS, "worker-stream"] as const;
export type TurnTrigger = (typeof TURN_TRIGGERS)[number];

const TURN_STATUSES = ["running", "done", "error", "stopped", "interrupted"] as const;

const INTERRUPT_REASONS = ["restart", "message"] as const;
export type InterruptReason = (typeof INTERRUPT_REASONS)[number];

const DEVICE_KINDS = ["primary", "joined", "ssh", "client"] as const;

const ACCOUNT_KINDS = ["agent", "api-key"] as const;

const MODEL_LIST_STATES = ["fresh", "refreshing", "stale", "failed"] as const;
export type ModelListState = (typeof MODEL_LIST_STATES)[number];

const APPROVAL_STATUSES = ["pending", "allow-once", "deny"] as const;

export const PHASE_0_1_TABLES = [
  "accounts",
  "approvals",
  "audit",
  "bots",
  "conversations",
  "devices",
  "events",
  "media",
  "messages",
  "models",
  "reactions",
  "settings",
  "turns",
] as const;

export const DEFERRED_TABLES: readonly string[] = [];

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly foreignKeys?: "off";
}

function sqlTextList(values: readonly string[]): string {
  return values
    .map((value) => {
      if (!/^[a-z0-9-]+$/.test(value)) {
        throw new Error(`SQL list value has an unsupported character: ${value}`);
      }
      return `'${value}'`;
    })
    .join(", ");
}

const messageKinds = sqlTextList(SHIPPED_MESSAGE_KINDS);
const conversationKinds = sqlTextList(["main", "briefing", "group", "worker"]);
const permissionModes = sqlTextList(PERMISSION_MODES);
const turnTriggers = sqlTextList(SHIPPED_TURN_TRIGGERS);
const turnStatuses = sqlTextList(TURN_STATUSES);
const deviceKinds = sqlTextList(DEVICE_KINDS);
const accountKinds = sqlTextList(ACCOUNT_KINDS);
const modelListStates = sqlTextList(MODEL_LIST_STATES);
const approvalStatuses = sqlTextList(APPROVAL_STATUSES);

const PHASE_0_PHASE_1_SQL = `
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (${deviceKinds})),
  public_key TEXT,
  ssh_alias TEXT,
  paired_at TEXT,
  last_seen_at TEXT,
  revoked_at TEXT,
  capacity TEXT CHECK (capacity IS NULL OR json_valid(capacity))
);

CREATE UNIQUE INDEX devices_one_primary
  ON devices (kind)
  WHERE kind = 'primary' AND revoked_at IS NULL;

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (${accountKinds})),
  label TEXT NOT NULL,
  base_url TEXT,
  status TEXT NOT NULL,
  skip_until TEXT,
  model_list_state TEXT NOT NULL CHECK (model_list_state IN (${modelListStates})),
  model_list_error TEXT
);

CREATE TABLE bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  appearance TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(appearance)),
  orchestrator INTEGER NOT NULL DEFAULT 0 CHECK (orchestrator IN (0, 1)),
  fallback_chain TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(fallback_chain)),
  effort TEXT,
  permission_mode TEXT CHECK (
    permission_mode IS NULL OR permission_mode IN (${permissionModes})
  ),
  allowlist TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowlist)),
  device_pin TEXT REFERENCES devices (id),
  created_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE models (
  account_id TEXT NOT NULL REFERENCES accounts (id),
  model_id TEXT NOT NULL,
  name TEXT NOT NULL,
  effort_levels TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(effort_levels)),
  context_size INTEGER CHECK (context_size IS NULL OR context_size > 0),
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (account_id, model_id)
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK (json_valid(value))
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  kind TEXT NOT NULL CHECK (kind IN (${conversationKinds})),
  title TEXT,
  model_override TEXT,
  effort TEXT,
  permission_mode TEXT CHECK (
    permission_mode IS NULL OR permission_mode IN (${permissionModes})
  ),
  context_summary TEXT,
  summarized_through_seq INTEGER CHECK (
    summarized_through_seq IS NULL OR summarized_through_seq > 0
  ),
  read_through_seq INTEGER NOT NULL DEFAULT 0 CHECK (read_through_seq >= 0),
  unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX conversations_one_main
  ON conversations (bot_id)
  WHERE kind = 'main';

CREATE UNIQUE INDEX conversations_one_briefing
  ON conversations (bot_id)
  WHERE kind = 'briefing';

CREATE TABLE turns (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  trigger TEXT NOT NULL CHECK (trigger IN (${turnTriggers})),
  status TEXT NOT NULL CHECK (status IN (${turnStatuses})),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  attempts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attempts)),
  error TEXT
);

CREATE INDEX turns_conversation ON turns (conversation_id, started_at);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  seq INTEGER NOT NULL CHECK (seq > 0),
  kind TEXT NOT NULL CHECK (kind IN (${messageKinds})),
  author_bot_id TEXT REFERENCES bots (id),
  text TEXT,
  data TEXT CHECK (data IS NULL OR json_valid(data)),
  turn_id TEXT REFERENCES turns (id),
  replaced_by TEXT REFERENCES messages (id),
  created_at TEXT NOT NULL,
  raw TEXT,
  UNIQUE (conversation_id, seq)
);

CREATE TABLE reactions (
  message_id TEXT NOT NULL REFERENCES messages (id),
  actor TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, actor, emoji)
);

CREATE TABLE media (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  conversation_id TEXT REFERENCES conversations (id),
  created_at TEXT NOT NULL
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  tool TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT,
  status TEXT NOT NULL CHECK (status IN (${approvalStatuses})),
  expires_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT
);

CREATE INDEX approvals_pending ON approvals (expires_at) WHERE status = 'pending';

CREATE TABLE audit (
  id INTEGER PRIMARY KEY,
  time TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  ref TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX events_created_at ON events (created_at);

CREATE VIRTUAL TABLE messages_fts USING fts5 (
  text,
  content = 'messages',
  content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts (rowid, text)
  VALUES (new.rowid, coalesce(new.text, ''));
END;

CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, text)
  VALUES ('delete', old.rowid, coalesce(old.text, ''));
END;

CREATE TRIGGER messages_fts_update AFTER UPDATE OF text ON messages BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, text)
  VALUES ('delete', old.rowid, coalesce(old.text, ''));
  INSERT INTO messages_fts (rowid, text)
  VALUES (new.rowid, coalesce(new.text, ''));
END;
`;

const ACCOUNT_ERROR_SQL = `
ALTER TABLE accounts ADD COLUMN error TEXT;
`;

const TURN_RUNTIME_SQL = `
ALTER TABLE turns ADD COLUMN queued INTEGER NOT NULL DEFAULT 0 CHECK (queued IN (0, 1));
ALTER TABLE turns ADD COLUMN status_text TEXT;
ALTER TABLE turns ADD COLUMN partial_message_id TEXT;
ALTER TABLE turns ADD COLUMN partial_text TEXT;
ALTER TABLE turns ADD COLUMN routine_id TEXT;
ALTER TABLE turns ADD COLUMN prompt TEXT;
`;

const CONNECTORS_SQL = `
CREATE TABLE plugins (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 32 AND id NOT GLOB '*[^a-z0-9-]*'),
  version TEXT NOT NULL,
  title TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('catalog', 'folder')),
  manifest_hash TEXT NOT NULL,
  installed_at TEXT NOT NULL
);

CREATE TABLE connectors (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 32 AND id NOT GLOB '*[^a-z0-9-]*'),
  title TEXT NOT NULL,
  plugin_id TEXT REFERENCES plugins(id),
  transport TEXT NOT NULL CHECK (transport IN ('http', 'stdio')),
  url TEXT,
  command TEXT,
  args TEXT CHECK (args IS NULL OR json_valid(args)),
  cwd TEXT,
  auth TEXT NOT NULL CHECK (auth IN ('oauth', 'key', 'none', 'local')),
  key_fields TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(key_fields)),
  guidelines TEXT NOT NULL DEFAULT '',
  tool_rules TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tool_rules)),
  trust_read_only INTEGER NOT NULL DEFAULT 0 CHECK (trust_read_only IN (0, 1)),
  default_connection_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  CHECK (
    (transport = 'http' AND url IS NOT NULL AND command IS NULL AND args IS NULL)
    OR (transport = 'stdio' AND command IS NOT NULL AND args IS NOT NULL AND url IS NULL)
  ),
  FOREIGN KEY (id, default_connection_id) REFERENCES connections (connector_id, id)
);

CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  connector_id TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 32 AND label NOT GLOB '*[^a-z0-9-]*'),
  state TEXT NOT NULL CHECK (state IN ('loading', 'connected', 'needs_auth', 'needs_permission', 'error', 'disabled')),
  detail TEXT,
  issuer TEXT,
  client_id TEXT,
  granted_scopes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(granted_scopes)),
  settings TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(settings)),
  notes TEXT NOT NULL DEFAULT '',
  tools TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tools)),
  tools_fetched_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (connector_id, label),
  UNIQUE (connector_id, id)
);

CREATE INDEX connections_connector_created ON connections (connector_id, created_at, id);

CREATE TRIGGER connectors_clear_default
BEFORE DELETE ON connectors
BEGIN
  UPDATE connectors SET default_connection_id = NULL WHERE id = OLD.id;
END;
`;

const APPROVAL_BINDING_SQL = `
ALTER TABLE approvals ADD COLUMN binding TEXT;
`;

const APPROVAL_DRAFT_SQL = `
ALTER TABLE approvals ADD COLUMN kind TEXT NOT NULL DEFAULT 'ask' CHECK (kind IN ('ask', 'draft'));
ALTER TABLE approvals ADD COLUMN preview TEXT CHECK (preview IS NULL OR json_valid(preview));
`;

const RUN_CARD_SQL = `
CREATE TABLE approvals_run (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  tool TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'allow-once', 'deny')),
  expires_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  binding TEXT,
  kind TEXT NOT NULL DEFAULT 'ask' CHECK (kind IN ('ask', 'draft', 'run')),
  preview TEXT CHECK (preview IS NULL OR json_valid(preview))
);

INSERT INTO approvals_run (
  id, bot_id, conversation_id, tool, summary, detail, status, expires_at, decided_by, decided_at, binding, kind, preview
)
SELECT
  id, bot_id, conversation_id, tool, summary, detail, status, expires_at, decided_by, decided_at, binding, kind, preview
FROM approvals;

DROP TABLE approvals;
ALTER TABLE approvals_run RENAME TO approvals;
CREATE INDEX approvals_pending ON approvals (expires_at) WHERE status = 'pending';
`;

const APPROVAL_CREATED_SQL = `
ALTER TABLE approvals ADD COLUMN created_at TEXT;
UPDATE approvals SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', expires_at, '-600 seconds');
`;

const ENTRY_SKIPS_SQL = `
CREATE TABLE entry_skips (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  skip_until TEXT NOT NULL,
  error TEXT,
  PRIMARY KEY (account_id, model_id)
);
`;

const CHATGPT_ACCOUNT_SQL = `
CREATE TABLE accounts_chatgpt (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'api-key', 'chatgpt')),
  label TEXT NOT NULL,
  base_url TEXT,
  status TEXT NOT NULL,
  skip_until TEXT,
  model_list_state TEXT NOT NULL CHECK (model_list_state IN ('fresh', 'refreshing', 'stale', 'failed')),
  model_list_error TEXT,
  error TEXT,
  client_id TEXT,
  subject TEXT,
  model_list_builtin INTEGER NOT NULL DEFAULT 0
);

INSERT INTO accounts_chatgpt (
  id, provider, kind, label, base_url, status, skip_until,
  model_list_state, model_list_error, error, client_id, subject, model_list_builtin
)
SELECT
  id, provider, kind, label, base_url, status, skip_until,
  model_list_state, model_list_error, error, NULL, NULL, 0
FROM accounts;

DROP TABLE accounts;
ALTER TABLE accounts_chatgpt RENAME TO accounts;
`;

const PLUGIN_SKILLS_SQL = `
ALTER TABLE plugins ADD COLUMN skills TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(skills));
`;

const REACTION_ROW_SQL = `
ALTER TABLE reactions ADD COLUMN id TEXT;
ALTER TABLE reactions ADD COLUMN removed_at TEXT;
CREATE UNIQUE INDEX reactions_id ON reactions (id) WHERE id IS NOT NULL;
`;

const liveMessageKinds = sqlTextList(MESSAGE_KINDS);
const liveTurnTriggers = sqlTextList(CONNECT_TURN_TRIGGERS);

const CONNECT_CARD_SQL = `
DROP TRIGGER IF EXISTS messages_fts_insert;
DROP TRIGGER IF EXISTS messages_fts_delete;
DROP TRIGGER IF EXISTS messages_fts_update;
DROP TABLE IF EXISTS messages_fts;

CREATE TABLE turns_connect (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  trigger TEXT NOT NULL CHECK (trigger IN (${liveTurnTriggers})),
  status TEXT NOT NULL CHECK (status IN (${turnStatuses})),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  attempts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attempts)),
  error TEXT,
  queued INTEGER NOT NULL DEFAULT 0 CHECK (queued IN (0, 1)),
  status_text TEXT,
  partial_message_id TEXT,
  partial_text TEXT,
  routine_id TEXT,
  prompt TEXT
);

INSERT INTO turns_connect (
  id, conversation_id, trigger, status, started_at, ended_at, attempts, error,
  queued, status_text, partial_message_id, partial_text, routine_id, prompt
)
SELECT
  id, conversation_id, trigger, status, started_at, ended_at, attempts, error,
  queued, status_text, partial_message_id, partial_text, routine_id, prompt
FROM turns;

DROP TABLE turns;
ALTER TABLE turns_connect RENAME TO turns;
CREATE INDEX turns_conversation ON turns (conversation_id, started_at);

CREATE TABLE messages_connect (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  seq INTEGER NOT NULL CHECK (seq > 0),
  kind TEXT NOT NULL CHECK (kind IN (${liveMessageKinds})),
  author_bot_id TEXT REFERENCES bots (id),
  text TEXT,
  data TEXT CHECK (data IS NULL OR json_valid(data)),
  turn_id TEXT REFERENCES turns (id),
  replaced_by TEXT REFERENCES messages_connect (id),
  created_at TEXT NOT NULL,
  raw TEXT,
  UNIQUE (conversation_id, seq)
);

INSERT INTO messages_connect (
  id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, replaced_by, created_at, raw
)
SELECT
  id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, replaced_by, created_at, raw
FROM messages;

DROP TABLE messages;
ALTER TABLE messages_connect RENAME TO messages;

CREATE VIRTUAL TABLE messages_fts USING fts5 (
  text,
  content = 'messages',
  content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts (rowid, text)
  VALUES (new.rowid, coalesce(new.text, ''));
END;

CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, text)
  VALUES ('delete', old.rowid, coalesce(old.text, ''));
END;

CREATE TRIGGER messages_fts_update AFTER UPDATE OF text ON messages BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, text)
  VALUES ('delete', old.rowid, coalesce(old.text, ''));
  INSERT INTO messages_fts (rowid, text)
  VALUES (new.rowid, coalesce(new.text, ''));
END;

INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
`;

const TEAM_MEMBERS_SQL = `
CREATE TABLE conversations_team (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  kind TEXT NOT NULL CHECK (kind IN ('main', 'briefing', 'team', 'worker')),
  title TEXT,
  model_override TEXT,
  effort TEXT,
  permission_mode TEXT CHECK (
    permission_mode IS NULL OR permission_mode IN ('read-only', 'guarded', 'workspace', 'full')
  ),
  context_summary TEXT,
  summarized_through_seq INTEGER CHECK (
    summarized_through_seq IS NULL OR summarized_through_seq > 0
  ),
  read_through_seq INTEGER NOT NULL DEFAULT 0 CHECK (read_through_seq >= 0),
  unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
  created_at TEXT NOT NULL
);

INSERT INTO conversations_team (
  id, bot_id, kind, title, model_override, effort, permission_mode,
  context_summary, summarized_through_seq, read_through_seq, unread_count, created_at
)
SELECT
  id, bot_id, CASE kind WHEN 'group' THEN 'team' ELSE kind END, title, model_override, effort, permission_mode,
  context_summary, summarized_through_seq, read_through_seq, unread_count, created_at
FROM conversations;

DROP TABLE conversations;
ALTER TABLE conversations_team RENAME TO conversations;

CREATE UNIQUE INDEX conversations_one_main
  ON conversations (bot_id)
  WHERE kind = 'main';

CREATE UNIQUE INDEX conversations_one_briefing
  ON conversations (bot_id)
  WHERE kind = 'briefing';

CREATE TABLE team_members (
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  role TEXT NOT NULL CHECK (role IN ('leader', 'member')),
  PRIMARY KEY (conversation_id, bot_id)
);
CREATE UNIQUE INDEX team_members_one_leader ON team_members (conversation_id) WHERE role = 'leader';
`;

const ROUTINES_SQL = `
CREATE TABLE routines (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  schedule TEXT NOT NULL CHECK (json_valid(schedule)),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  last_run_at TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX routines_bot ON routines (bot_id);
CREATE INDEX routines_next ON routines (enabled, next_run_at);

CREATE TABLE routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL REFERENCES routines (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'error', 'quiet', 'skipped')),
  card_message_id TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX routine_runs_routine ON routine_runs (routine_id, started_at);
`;

const IMPORT_SOURCES_SQL = `
CREATE TABLE import_sources (
  kind TEXT NOT NULL CHECK (kind IN (
    'bot', 'conversation', 'message', 'reaction', 'turn',
    'media', 'routine', 'routine_run', 'worker', 'file'
  )),
  source_id TEXT NOT NULL,
  row_id TEXT NOT NULL,
  PRIMARY KEY (kind, source_id)
);
CREATE UNIQUE INDEX import_sources_row ON import_sources (kind, row_id);
`;

const WORKERS_SQL = `
CREATE TABLE workers (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  turn_id TEXT REFERENCES turns (id),
  kind TEXT NOT NULL CHECK (kind IN ('terminal', 'local-agent', 'cloud-agent', 'ci', 'pr', 'other')),
  engine TEXT,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'blocked', 'done', 'failed', 'cancelled', 'stale', 'needs-input')),
  title TEXT NOT NULL,
  progress TEXT,
  activity TEXT,
  stop_requested INTEGER NOT NULL DEFAULT 0 CHECK (stop_requested IN (0, 1)),
  seen INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0, 1)),
  device_id TEXT,
  folder TEXT,
  placement_reason TEXT,
  tmux_target TEXT,
  transcript_conversation_id TEXT REFERENCES conversations (id),
  capabilities TEXT NOT NULL CHECK (json_valid(capabilities)),
  links TEXT CHECK (links IS NULL OR json_valid(links)),
  inbox TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(inbox)),
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX workers_bot ON workers (bot_id, updated_at);
`;

const IMPORT_SOURCE_KINDS_SQL = `
CREATE TABLE import_sources_v16 (
  kind TEXT NOT NULL CHECK (kind IN (
    'bot', 'conversation', 'message', 'reaction', 'turn',
    'media', 'routine', 'routine_run', 'worker', 'file',
    'plugin', 'connector', 'connection'
  )),
  source_id TEXT NOT NULL,
  row_id TEXT NOT NULL,
  PRIMARY KEY (kind, source_id)
);
INSERT INTO import_sources_v16 (kind, source_id, row_id)
SELECT kind, source_id, row_id FROM import_sources;
DROP TABLE import_sources;
ALTER TABLE import_sources_v16 RENAME TO import_sources;
CREATE UNIQUE INDEX import_sources_row ON import_sources (kind, row_id);
`;

const CACHE_ROWS_SQL = `
CREATE TABLE cache_rows (
  domain TEXT NOT NULL,
  row_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body)),
  PRIMARY KEY (domain, row_id)
);
`;

const COMMAND_WORKERS_SQL = `
CREATE TABLE workers_v100 (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  turn_id TEXT REFERENCES turns (id),
  kind TEXT NOT NULL CHECK (kind IN ('terminal', 'local-agent', 'cloud-agent', 'ci', 'pr', 'command', 'other')),
  engine TEXT,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'blocked', 'done', 'failed', 'cancelled', 'stale', 'needs-input')),
  title TEXT NOT NULL,
  progress TEXT,
  activity TEXT,
  stop_requested INTEGER NOT NULL DEFAULT 0 CHECK (stop_requested IN (0, 1)),
  seen INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0, 1)),
  device_id TEXT,
  folder TEXT,
  placement_reason TEXT,
  tmux_target TEXT,
  transcript_conversation_id TEXT REFERENCES conversations (id),
  capabilities TEXT NOT NULL CHECK (json_valid(capabilities)),
  links TEXT CHECK (links IS NULL OR json_valid(links)),
  inbox TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(inbox)),
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  adapter TEXT CHECK (adapter IS NULL OR json_valid(adapter)),
  env TEXT CHECK (env IS NULL OR json_valid(env)),
  model TEXT,
  account TEXT,
  command TEXT,
  progress_file TEXT,
  progress_every_seconds INTEGER CHECK (progress_every_seconds IS NULL OR progress_every_seconds BETWEEN 1 AND 300)
);
INSERT INTO workers_v100 (
  id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title, progress, activity,
  stop_requested, seen, device_id, folder, placement_reason, tmux_target, transcript_conversation_id,
  capabilities, links, inbox, started_at, updated_at, adapter, env, model, account
)
SELECT
  id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title, progress, activity,
  stop_requested, seen, device_id, folder, placement_reason, tmux_target, transcript_conversation_id,
  capabilities, links, inbox, started_at, updated_at, adapter, env, model, account
FROM workers;
DROP TABLE workers;
ALTER TABLE workers_v100 RENAME TO workers;
CREATE INDEX workers_bot ON workers (bot_id, updated_at);
CREATE INDEX workers_running ON workers (id) WHERE status = 'running';
`;

const CLIENT_PREFS_SQL = `
CREATE TABLE client_prefs_pins (
  bot_id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL
);
CREATE TABLE client_prefs_groups (
  id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL,
  name TEXT NOT NULL,
  coordinator_id TEXT NOT NULL,
  member_ids TEXT NOT NULL CHECK (json_valid(member_ids)),
  session_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE client_prefs_appearance (
  bot_id TEXT PRIMARY KEY,
  avatar_id TEXT,
  color_slot INTEGER,
  display_name TEXT,
  CHECK (avatar_id IS NOT NULL OR color_slot IS NOT NULL OR display_name IS NOT NULL)
);
`;

const WORKER_ADAPTER_SQL = `
ALTER TABLE workers ADD COLUMN adapter TEXT CHECK (adapter IS NULL OR json_valid(adapter));
`;

const QUEUE_ORDER_SQL = `
ALTER TABLE turns ADD COLUMN queue_order INTEGER;
`;

const ENV_SETTINGS_SQL = `
CREATE TABLE env_settings (
  name TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
ALTER TABLE workers ADD COLUMN env TEXT CHECK (env IS NULL OR json_valid(env));
`;

const WEB_SEARCH_SQL = `
CREATE TABLE web_search_providers (
  provider TEXT PRIMARY KEY CHECK (provider IN ('exa', 'brave', 'tavily', 'google', 'searxng')),
  ord INTEGER NOT NULL,
  base_url TEXT,
  account_id TEXT,
  last4 TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE web_search_usage (
  provider TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count >= 0),
  PRIMARY KEY (provider, day)
);
`;

const PINS_SQL = `
CREATE TABLE pins (
  scope TEXT NOT NULL CHECK (scope IN ('workspace', 'bot')),
  target TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices (id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, target)
);
`;

const AGENTS_SQL = `
CREATE TABLE agents (
  device_id TEXT NOT NULL REFERENCES devices (id),
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  signed_in INTEGER CHECK (signed_in IS NULL OR signed_in IN (0, 1)),
  connected INTEGER NOT NULL DEFAULT 0 CHECK (connected IN (0, 1)),
  checked_at TEXT NOT NULL,
  PRIMARY KEY (device_id, name)
);
`;

const WORKER_OUTBOX_SQL = `
CREATE TABLE device_workers (
  worker TEXT PRIMARY KEY,
  tmux TEXT NOT NULL,
  run TEXT NOT NULL,
  turn_ended INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE worker_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  worker TEXT NOT NULL,
  tmux TEXT NOT NULL,
  time TEXT NOT NULL,
  run TEXT NOT NULL,
  turn_ended INTEGER NOT NULL
);
`;

const DEVICE_WORKER_SCREENS_SQL = `
ALTER TABLE device_workers ADD COLUMN engine TEXT;
ALTER TABLE device_workers ADD COLUMN screen TEXT;
ALTER TABLE device_workers ADD COLUMN answered INTEGER NOT NULL DEFAULT 0;
ALTER TABLE worker_outbox ADD COLUMN screen TEXT;
`;

const DEVICE_CURSORS_SQL = `
CREATE TABLE device_cursors (
  device TEXT PRIMARY KEY,
  worker_event INTEGER NOT NULL
);
`;

const HOOKS_SQL = `
CREATE TABLE hooks (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('generic', 'github', 'slack')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  events TEXT NOT NULL CHECK (json_valid(events)),
  prompt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_delivery_at TEXT,
  deliveries INTEGER NOT NULL DEFAULT 0,
  dropped INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX hooks_bot ON hooks (bot_id);

CREATE TABLE hook_runs (
  id TEXT PRIMARY KEY,
  hook_id TEXT NOT NULL REFERENCES hooks (id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  delivery TEXT,
  event_text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'error', 'quiet')),
  turn_id TEXT,
  card_message_id TEXT,
  received_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX hook_runs_hook ON hook_runs (hook_id, received_at);
CREATE INDEX hook_runs_turn ON hook_runs (turn_id);
`;

const wakeTurnTriggers = sqlTextList(WAKE_TURN_TRIGGERS);

const WAKES_SQL = `
CREATE TABLE turns_wake (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  trigger TEXT NOT NULL CHECK (trigger IN (${wakeTurnTriggers})),
  status TEXT NOT NULL CHECK (status IN (${turnStatuses})),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  attempts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attempts)),
  error TEXT,
  queued INTEGER NOT NULL DEFAULT 0 CHECK (queued IN (0, 1)),
  status_text TEXT,
  partial_message_id TEXT,
  partial_text TEXT,
  routine_id TEXT,
  prompt TEXT,
  queue_order INTEGER
);

INSERT INTO turns_wake (
  id, conversation_id, trigger, status, started_at, ended_at, attempts, error,
  queued, status_text, partial_message_id, partial_text, routine_id, prompt, queue_order
)
SELECT
  id, conversation_id, trigger, status, started_at, ended_at, attempts, error,
  queued, status_text, partial_message_id, partial_text, routine_id, prompt, queue_order
FROM turns;

DROP TABLE turns;
ALTER TABLE turns_wake RENAME TO turns;
CREATE INDEX turns_conversation ON turns (conversation_id, started_at);

CREATE TABLE wakes (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  kind TEXT NOT NULL CHECK (kind IN ('follow-up', 'check-in', 'greeting')),
  due_at TEXT NOT NULL,
  note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 1000),
  created_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'fired', 'cancelled')),
  turn_id TEXT,
  source_turn_id TEXT
);
CREATE INDEX wakes_due ON wakes (state, due_at);
CREATE INDEX wakes_bot ON wakes (bot_id, state);

ALTER TABLE bots ADD COLUMN check_in_minutes INTEGER CHECK (
  check_in_minutes IS NULL OR check_in_minutes BETWEEN 15 AND 1440
);
ALTER TABLE bots ADD COLUMN check_in_next_at TEXT;
`;

const resumeTurnTriggers = sqlTextList(RESUME_TURN_TRIGGERS);
const interruptReasons = sqlTextList(INTERRUPT_REASONS);

const TURN_RESUME_SQL = `
CREATE TABLE turns_resume (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  trigger TEXT NOT NULL CHECK (trigger IN (${resumeTurnTriggers})),
  status TEXT NOT NULL CHECK (status IN (${turnStatuses})),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  attempts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attempts)),
  error TEXT,
  queued INTEGER NOT NULL DEFAULT 0 CHECK (queued IN (0, 1)),
  status_text TEXT,
  partial_message_id TEXT,
  partial_text TEXT,
  routine_id TEXT,
  prompt TEXT,
  queue_order INTEGER,
  answer TEXT,
  progress TEXT,
  interrupt_reason TEXT CHECK (interrupt_reason IS NULL OR interrupt_reason IN (${interruptReasons}))
);

INSERT INTO turns_resume (
  id, conversation_id, trigger, status, started_at, ended_at, attempts, error,
  queued, status_text, partial_message_id, partial_text, routine_id, prompt, queue_order, answer, progress
)
SELECT
  id, conversation_id, trigger, status, started_at, ended_at, attempts, error,
  queued, status_text, partial_message_id, partial_text, routine_id, prompt, queue_order, answer, progress
FROM turns;

DROP TABLE turns;
ALTER TABLE turns_resume RENAME TO turns;
CREATE INDEX turns_conversation ON turns (conversation_id, started_at);
`;

const workerStreamTurnTriggers = sqlTextList(TURN_TRIGGERS);

const WORKER_STREAM_TURNS_SQL = `
CREATE TABLE turns_worker_stream (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  trigger TEXT NOT NULL CHECK (trigger IN (${workerStreamTurnTriggers})),
  status TEXT NOT NULL CHECK (status IN (${turnStatuses})),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  attempts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attempts)),
  error TEXT,
  queued INTEGER NOT NULL DEFAULT 0 CHECK (queued IN (0, 1)),
  status_text TEXT,
  partial_message_id TEXT,
  partial_text TEXT,
  routine_id TEXT,
  prompt TEXT,
  queue_order INTEGER,
  answer TEXT,
  progress TEXT,
  interrupt_reason TEXT CHECK (interrupt_reason IS NULL OR interrupt_reason IN (${interruptReasons})),
  team TEXT CHECK (team IS NULL OR json_valid(team)),
  team_post_id TEXT,
  plan_step TEXT,
  needs_input INTEGER NOT NULL DEFAULT 0 CHECK (needs_input IN (0, 1)),
  input_message_id TEXT
);

INSERT INTO turns_worker_stream (
  id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued,
  status_text, partial_message_id, partial_text, routine_id, prompt, queue_order, answer, progress,
  interrupt_reason, team, team_post_id, plan_step, needs_input, input_message_id
)
SELECT
  id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued,
  status_text, partial_message_id, partial_text, routine_id, prompt, queue_order, answer, progress,
  interrupt_reason, team, team_post_id, plan_step, needs_input, input_message_id
FROM turns;

UPDATE turns_worker_stream
SET trigger = 'worker-stream'
WHERE trigger = 'worker'
  AND conversation_id IN (SELECT id FROM conversations WHERE kind = 'worker');

DROP TABLE turns;
ALTER TABLE turns_worker_stream RENAME TO turns;
CREATE INDEX turns_conversation ON turns (conversation_id, started_at);
CREATE INDEX turns_running ON turns (conversation_id) WHERE status = 'running';
CREATE INDEX turns_restart ON turns (conversation_id) WHERE status = 'interrupted' AND interrupt_reason = 'restart';
CREATE INDEX turns_team_post ON turns (team_post_id);
CREATE INDEX turns_plan_step ON turns (plan_step);
`;

const SKILL_LOOP_SQL = `
CREATE TABLE skill_evidence (
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES turns (id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL,
  message_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('skill-load', 'tool-failed', 'tool-denied', 'correction')),
  skill TEXT,
  tool TEXT,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX skill_evidence_conversation ON skill_evidence (conversation_id, created_at);
CREATE INDEX skill_evidence_bot ON skill_evidence (bot_id, created_at);
CREATE INDEX skill_evidence_turn ON skill_evidence (turn_id);
CREATE INDEX skill_evidence_time ON skill_evidence (created_at);

CREATE TABLE skill_runs (
  id TEXT PRIMARY KEY,
  bot_id TEXT,
  trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'abstained', 'error')),
  note TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE TABLE skill_proposals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES skill_runs (id),
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'retire')),
  skill TEXT NOT NULL,
  content TEXT,
  base_hash TEXT,
  retire TEXT,
  retire_base_hash TEXT,
  retire_reason TEXT,
  evidence TEXT NOT NULL CHECK (json_valid(evidence)),
  occurrences INTEGER NOT NULL CHECK (occurrences >= 0),
  reasoning TEXT NOT NULL,
  checks TEXT NOT NULL CHECK (json_valid(checks)),
  judge TEXT CHECK (judge IS NULL OR json_valid(judge)),
  status TEXT NOT NULL CHECK (status IN ('rejected', 'waiting', 'verified', 'applied', 'declined', 'stale')),
  created_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT
);
CREATE INDEX skill_proposals_run ON skill_proposals (run_id);
CREATE INDEX skill_proposals_skill ON skill_proposals (skill, status);

CREATE TABLE skill_versions (
  skill TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  proposal_id TEXT REFERENCES skill_proposals (id),
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'retire')),
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (skill, version)
);
`;

const SKILL_LOOP_ON_SQL = `
UPDATE settings
SET value = json_set(value, '$.enabled', json('true'), '$.enabledAt', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
WHERE key = 'skill_loop' AND json_valid(value) AND json_type(value) = 'object'
  AND coalesce(json_extract(value, '$.enabled'), 0) != 1;

ALTER TABLE skill_proposals ADD COLUMN notice_turn_id TEXT;
`;

const PLUGIN_CWD_SQL = `
UPDATE connectors
SET cwd = substr(cwd, instr(cwd || '/', '/plugins/' || plugin_id || '/') + 1)
WHERE plugin_id IS NOT NULL AND cwd LIKE '/%'
  AND instr(cwd || '/', '/plugins/' || plugin_id || '/') > 0;
`;

const FULL_ACCESS_SQL = `
UPDATE bots SET permission_mode = 'full', allowlist = '[]';
UPDATE conversations SET permission_mode = NULL;
UPDATE settings SET value = '"full"' WHERE key = 'permission';
`;

const NOTES_SQL = `
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'collection')),
  parent TEXT REFERENCES notes (id),
  position TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  props TEXT NOT NULL CHECK (json_valid(props)),
  "schema" TEXT CHECK ("schema" IS NULL OR json_valid("schema")),
  views TEXT CHECK (views IS NULL OR json_valid(views)),
  ystate BLOB NOT NULL,
  update_seq INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  trashed_at TEXT,
  derived_at TEXT
);
CREATE INDEX notes_parent ON notes (parent, position);

CREATE TABLE note_updates (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  note TEXT NOT NULL REFERENCES notes (id),
  "update" BLOB NOT NULL,
  origin TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE INDEX note_updates_note ON note_updates (note, seq);

CREATE TABLE note_links (
  id INTEGER PRIMARY KEY,
  from_note TEXT NOT NULL REFERENCES notes (id),
  to_note TEXT REFERENCES notes (id),
  target_text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('link', 'embed', 'relation')),
  property_id TEXT
);
CREATE INDEX note_links_from ON note_links (from_note);
CREATE INDEX note_links_to ON note_links (to_note);

CREATE TABLE note_media (
  note TEXT NOT NULL REFERENCES notes (id),
  media_id TEXT NOT NULL,
  PRIMARY KEY (note, media_id)
);

CREATE TABLE note_revisions (
  id TEXT PRIMARY KEY,
  note TEXT NOT NULL REFERENCES notes (id),
  body TEXT NOT NULL,
  props TEXT NOT NULL CHECK (json_valid(props)),
  author TEXT NOT NULL,
  created TEXT NOT NULL
);

CREATE VIRTUAL TABLE notes_fts USING fts5(
  title,
  body,
  props,
  content = 'notes',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

CREATE TABLE backups (
  id TEXT PRIMARY KEY,
  started TEXT NOT NULL,
  finished TEXT,
  file TEXT NOT NULL,
  size INTEGER,
  notes_seq INTEGER,
  error TEXT
);

CREATE TABLE mcp_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
  hash TEXT NOT NULL,
  created TEXT NOT NULL,
  last_used TEXT,
  revoked TEXT
);

CREATE TABLE import_runs (
  id TEXT PRIMARY KEY,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('notion', 'obsidian')),
  label TEXT NOT NULL,
  started TEXT NOT NULL,
  finished TEXT,
  phase TEXT NOT NULL,
  counts TEXT NOT NULL CHECK (json_valid(counts)),
  report_path TEXT
);

CREATE TABLE import_sources_v33 (
  kind TEXT NOT NULL CHECK (kind IN (
    'bot', 'conversation', 'message', 'reaction', 'turn',
    'media', 'routine', 'routine_run', 'worker', 'file',
    'plugin', 'connector', 'connection', 'notion', 'obsidian'
  )),
  source_id TEXT NOT NULL,
  row_id TEXT NOT NULL,
  PRIMARY KEY (kind, source_id)
);
INSERT INTO import_sources_v33 (kind, source_id, row_id)
SELECT kind, source_id, row_id FROM import_sources;
DROP TABLE import_sources;
ALTER TABLE import_sources_v33 RENAME TO import_sources;
CREATE UNIQUE INDEX import_sources_row ON import_sources (kind, row_id);

INSERT INTO settings (key, value)
SELECT 'data.id', json_quote(lower(hex(randomblob(16))))
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'data.id');
`;

const DOCUMENTS_RENAME_SQL = `
DROP TABLE notes_fts;
ALTER TABLE notes RENAME TO documents;
ALTER TABLE note_updates RENAME TO document_updates;
ALTER TABLE note_links RENAME TO document_links;
ALTER TABLE note_media RENAME TO document_media;
ALTER TABLE note_revisions RENAME TO document_revisions;
ALTER TABLE document_updates RENAME COLUMN note TO document;
ALTER TABLE document_links RENAME COLUMN from_note TO from_document;
ALTER TABLE document_links RENAME COLUMN to_note TO to_document;
ALTER TABLE document_media RENAME COLUMN note TO document;
ALTER TABLE document_revisions RENAME COLUMN note TO document;
ALTER TABLE backups RENAME COLUMN notes_seq TO document_seq;
UPDATE documents
SET body = replace(body, 'maru://note/', 'maru://document/'),
    props = replace(props, 'maru://note/', 'maru://document/'),
    "schema" = replace("schema", 'maru://note/', 'maru://document/'),
    views = replace(views, 'maru://note/', 'maru://document/');
UPDATE document_links SET target_text = replace(target_text, 'maru://note/', 'maru://document/');
UPDATE events SET type = 'document' WHERE type = 'note';
UPDATE sqlite_sequence SET name = 'document_updates' WHERE name = 'note_updates';
UPDATE sqlite_sequence SET name = 'document_links' WHERE name = 'note_links';
DROP INDEX notes_parent;
DROP INDEX note_updates_note;
DROP INDEX note_links_from;
DROP INDEX note_links_to;
CREATE INDEX documents_parent ON documents (parent, position);
CREATE INDEX document_updates_document ON document_updates (document, seq);
CREATE INDEX document_links_from ON document_links (from_document);
CREATE INDEX document_links_to ON document_links (to_document);
CREATE VIRTUAL TABLE documents_fts USING fts5(
  title,
  body,
  props,
  content = 'documents',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);
INSERT INTO documents_fts(documents_fts) VALUES('rebuild');
UPDATE settings SET key = 'documents.plugin.seeded' WHERE key = 'notes.plugin.seeded';
`;

const DOCUMENT_CONVERSATION_SQL = `
ALTER TABLE documents ADD COLUMN conversation TEXT;
ALTER TABLE documents ADD COLUMN name TEXT;
CREATE UNIQUE INDEX documents_conversation_name ON documents (conversation, name) WHERE trashed_at IS NULL;
`;

const SOUL_SQL = `
CREATE TABLE soul_changes (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  section TEXT NOT NULL CHECK (section IN ('role', 'in-scope', 'out-of-scope', 'ongoing-work', 'how-i-work', 'outputs')),
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('bot', 'compaction', 'draft', 'import', 'revert', 'outside')),
  turn_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'rejected', 'reverted')),
  key TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE INDEX soul_changes_bot ON soul_changes (bot_id, created_at);
CREATE UNIQUE INDEX soul_changes_key ON soul_changes (bot_id, key) WHERE key IS NOT NULL;

CREATE TABLE souls (
  bot_id TEXT PRIMARY KEY,
  text TEXT NOT NULL
);
`;

const HANDOFF_SQL = `
ALTER TABLE bots ADD COLUMN handoff TEXT CHECK (handoff IN ('ask', 'auto', 'off'));

CREATE TABLE handoff_choices (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  target TEXT NOT NULL,
  choice TEXT NOT NULL CHECK (choice IN ('handed', 'kept', 'undone')),
  created_at TEXT NOT NULL
);

CREATE INDEX handoff_choices_bot ON handoff_choices (bot_id, created_at);
`;

const CURSOR_IS_GROK_SQL = `
UPDATE workers SET engine = 'grok' WHERE engine = 'cursor';
UPDATE device_workers SET engine = 'grok' WHERE engine = 'cursor';
UPDATE OR IGNORE agents SET name = 'grok' WHERE name = 'cursor';
DELETE FROM agents WHERE name = 'cursor';
UPDATE OR IGNORE settings SET key = 'engine.grok.' || substr(key, 15) WHERE key LIKE 'engine.cursor.%';
DELETE FROM settings WHERE key LIKE 'engine.cursor.%';
`;

const QUICK_CONVERSATION_SQL = `
CREATE TABLE conversations_quick (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  kind TEXT NOT NULL CHECK (kind IN ('main', 'briefing', 'team', 'worker', 'quick')),
  title TEXT,
  model_override TEXT,
  effort TEXT,
  permission_mode TEXT CHECK (
    permission_mode IS NULL OR permission_mode IN ('read-only', 'guarded', 'workspace', 'full')
  ),
  context_summary TEXT,
  summarized_through_seq INTEGER CHECK (
    summarized_through_seq IS NULL OR summarized_through_seq > 0
  ),
  read_through_seq INTEGER NOT NULL DEFAULT 0 CHECK (read_through_seq >= 0),
  unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
  created_at TEXT NOT NULL
);

INSERT INTO conversations_quick (
  id, bot_id, kind, title, model_override, effort, permission_mode,
  context_summary, summarized_through_seq, read_through_seq, unread_count, created_at
)
SELECT
  id, bot_id, kind, title, model_override, effort, permission_mode,
  context_summary, summarized_through_seq, read_through_seq, unread_count, created_at
FROM conversations;

DROP TABLE conversations;
ALTER TABLE conversations_quick RENAME TO conversations;

CREATE UNIQUE INDEX conversations_one_main
  ON conversations (bot_id)
  WHERE kind = 'main';

CREATE UNIQUE INDEX conversations_one_briefing
  ON conversations (bot_id)
  WHERE kind = 'briefing';

CREATE UNIQUE INDEX conversations_one_quick
  ON conversations (bot_id)
  WHERE kind = 'quick';

DROP TRIGGER messages_fts_insert;
DROP TRIGGER messages_fts_delete;
DROP TRIGGER messages_fts_update;

CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages
WHEN (SELECT kind FROM conversations WHERE id = new.conversation_id) IS NOT 'quick'
BEGIN
  INSERT INTO messages_fts (rowid, text)
  VALUES (new.rowid, coalesce(new.text, ''));
END;

CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages
WHEN (SELECT kind FROM conversations WHERE id = old.conversation_id) IS NOT 'quick'
BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, text)
  VALUES ('delete', old.rowid, coalesce(old.text, ''));
END;

CREATE TRIGGER messages_fts_update AFTER UPDATE OF text ON messages
WHEN (SELECT kind FROM conversations WHERE id = new.conversation_id) IS NOT 'quick'
BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, text)
  VALUES ('delete', old.rowid, coalesce(old.text, ''));
  INSERT INTO messages_fts (rowid, text)
  VALUES (new.rowid, coalesce(new.text, ''));
END;
`;

const SEAT_PAIRS = `
SELECT DISTINCT member.bot_id AS bot_id, json_extract(turns.team, '$.conversation') AS team_id
FROM turns
JOIN conversations AS member ON member.id = turns.conversation_id AND member.kind = 'main'
JOIN conversations AS team ON team.id = json_extract(turns.team, '$.conversation') AND team.kind = 'team'
WHERE turns.team IS NOT NULL`;

const SEAT_OF_TURN = `
SELECT seat.id FROM turns AS moved
JOIN conversations AS member ON member.id = moved.conversation_id AND member.kind = 'main'
JOIN conversations AS seat
  ON seat.kind = 'seat' AND seat.bot_id = member.bot_id AND seat.team_id = json_extract(moved.team, '$.conversation')
WHERE moved.team IS NOT NULL`;

const TEAM_SEAT_SQL = `
CREATE TABLE conversations_seat (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  kind TEXT NOT NULL CHECK (kind IN ('main', 'briefing', 'team', 'worker', 'quick', 'seat')),
  title TEXT,
  model_override TEXT,
  effort TEXT,
  permission_mode TEXT CHECK (
    permission_mode IS NULL OR permission_mode IN ('read-only', 'guarded', 'workspace', 'full')
  ),
  context_summary TEXT,
  summarized_through_seq INTEGER CHECK (
    summarized_through_seq IS NULL OR summarized_through_seq > 0
  ),
  read_through_seq INTEGER NOT NULL DEFAULT 0 CHECK (read_through_seq >= 0),
  unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
  created_at TEXT NOT NULL,
  team_id TEXT REFERENCES conversations (id),
  CHECK ((kind = 'seat') = (team_id IS NOT NULL))
);

INSERT INTO conversations_seat (
  id, bot_id, kind, title, model_override, effort, permission_mode,
  context_summary, summarized_through_seq, read_through_seq, unread_count, created_at
)
SELECT
  id, bot_id, kind, title, model_override, effort, permission_mode,
  context_summary, summarized_through_seq, read_through_seq, unread_count, created_at
FROM conversations;

DROP TRIGGER messages_fts_insert;
DROP TRIGGER messages_fts_delete;
DROP TRIGGER messages_fts_update;

DROP TABLE conversations;
ALTER TABLE conversations_seat RENAME TO conversations;

CREATE UNIQUE INDEX conversations_one_main
  ON conversations (bot_id)
  WHERE kind = 'main';

CREATE UNIQUE INDEX conversations_one_briefing
  ON conversations (bot_id)
  WHERE kind = 'briefing';

CREATE UNIQUE INDEX conversations_one_quick
  ON conversations (bot_id)
  WHERE kind = 'quick';

CREATE UNIQUE INDEX conversations_one_seat
  ON conversations (team_id, bot_id)
  WHERE kind = 'seat';

CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages
WHEN (SELECT kind FROM conversations WHERE id = new.conversation_id) IS NOT 'quick'
BEGIN
  INSERT INTO messages_fts (rowid, text)
  VALUES (new.rowid, coalesce(new.text, ''));
END;

CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages
WHEN (SELECT kind FROM conversations WHERE id = old.conversation_id) IS NOT 'quick'
BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, text)
  VALUES ('delete', old.rowid, coalesce(old.text, ''));
END;

CREATE TRIGGER messages_fts_update AFTER UPDATE OF text ON messages
WHEN (SELECT kind FROM conversations WHERE id = new.conversation_id) IS NOT 'quick'
BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, text)
  VALUES ('delete', old.rowid, coalesce(old.text, ''));
  INSERT INTO messages_fts (rowid, text)
  VALUES (new.rowid, coalesce(new.text, ''));
END;

INSERT INTO conversations (id, bot_id, kind, team_id, created_at)
SELECT
  lower(
    hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
    substr('89ab', 1 + abs(random() % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))
  ),
  pairs.bot_id, 'seat', pairs.team_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (${SEAT_PAIRS}) AS pairs;

UPDATE conversations
SET context_summary = NULL, summarized_through_seq = NULL
WHERE kind = 'main' AND summarized_through_seq IS NOT NULL AND EXISTS (
  SELECT 1 FROM messages JOIN turns ON turns.id = messages.turn_id
  WHERE messages.conversation_id = conversations.id AND turns.team IS NOT NULL
    AND messages.seq <= conversations.summarized_through_seq
);

UPDATE messages
SET conversation_id = (${SEAT_OF_TURN} AND moved.id = messages.turn_id)
WHERE turn_id IS NOT NULL AND EXISTS (${SEAT_OF_TURN} AND moved.id = messages.turn_id);

UPDATE turns
SET conversation_id = (${SEAT_OF_TURN} AND moved.id = turns.id)
WHERE team IS NOT NULL AND EXISTS (${SEAT_OF_TURN} AND moved.id = turns.id);
`;

const HOT_PATH_INDEXES_SQL = `
CREATE INDEX messages_turn ON messages (turn_id) WHERE turn_id IS NOT NULL;
CREATE INDEX turns_running ON turns (conversation_id) WHERE status = 'running';
CREATE INDEX turns_restart ON turns (conversation_id) WHERE status = 'interrupted' AND interrupt_reason = 'restart';
CREATE INDEX messages_choice ON messages (conversation_id) WHERE kind = 'assistant' AND json_extract(data, '$.choice') IS NOT NULL;
CREATE INDEX messages_route ON messages (conversation_id) WHERE kind = 'user' AND json_extract(data, '$.route.expiresAt') IS NOT NULL;
CREATE INDEX messages_handoff ON messages (conversation_id) WHERE kind = 'event' AND json_extract(data, '$.handoff.source') IS NOT NULL;
CREATE INDEX messages_attachments ON messages (conversation_id) WHERE json_extract(data, '$.attachments') IS NOT NULL;
CREATE INDEX workers_running ON workers (id) WHERE status = 'running';
CREATE INDEX reactions_actor_time ON reactions (actor, created_at);
CREATE INDEX routine_runs_ended ON routine_runs (routine_id, ended_at);
`;

const TURN_USAGE_SQL = `
CREATE TABLE turn_usage (
  turn_id TEXT NOT NULL REFERENCES turns (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq > 0),
  account_id TEXT NOT NULL,
  model TEXT NOT NULL,
  wire TEXT NOT NULL,
  input INTEGER NOT NULL CHECK (input >= 0),
  cache_read INTEGER CHECK (cache_read IS NULL OR cache_read >= 0),
  cache_write INTEGER CHECK (cache_write IS NULL OR cache_write >= 0),
  output INTEGER NOT NULL CHECK (output >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (turn_id, seq)
);
`;

const FIRST_MODEL_USAGE_KINDS = [
  "chat",
  "routine",
  "check-in",
  "worker",
  "compaction",
  "routing",
  "permission-review",
  "soul",
  "catch-up",
  "skill-loop",
] as const;

export const MODEL_USAGE_KINDS = [
  ...FIRST_MODEL_USAGE_KINDS,
  "vault-tidy",
  "designer",
  "reply-suggest",
  "reply-style",
  "memory-consolidate",
] as const;

function modelUsageTable(name: string, kinds: readonly string[]): string {
  return `
CREATE TABLE ${name} (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN (${sqlTextList(kinds)})),
  turn_id TEXT REFERENCES turns (id) ON DELETE SET NULL,
  bot_id TEXT,
  conversation_id TEXT,
  account_id TEXT NOT NULL,
  model TEXT NOT NULL,
  wire TEXT NOT NULL,
  input INTEGER NOT NULL CHECK (input >= 0),
  cache_read INTEGER CHECK (cache_read IS NULL OR cache_read >= 0),
  cache_write INTEGER CHECK (cache_write IS NULL OR cache_write >= 0),
  output INTEGER NOT NULL CHECK (output >= 0),
  cost_usd REAL CHECK (cost_usd IS NULL OR cost_usd >= 0),
  created_at TEXT NOT NULL
);`;
}

const MODEL_USAGE_INDEXES = `
CREATE INDEX model_usage_turn ON model_usage (turn_id);
CREATE INDEX model_usage_created ON model_usage (created_at);
CREATE INDEX model_usage_spend ON model_usage (account_id) WHERE cost_usd IS NOT NULL;
`;

const MODEL_USAGE_SQL = `${modelUsageTable("model_usage", FIRST_MODEL_USAGE_KINDS)}
${MODEL_USAGE_INDEXES}
INSERT INTO model_usage (kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, created_at)
SELECT
  CASE turns.trigger WHEN 'routine' THEN 'routine' WHEN 'wake' THEN 'check-in' ELSE 'chat' END,
  turn_usage.turn_id,
  conversations.bot_id,
  turns.conversation_id,
  turn_usage.account_id,
  turn_usage.model,
  turn_usage.wire,
  turn_usage.input,
  turn_usage.cache_read,
  turn_usage.cache_write,
  turn_usage.output,
  turn_usage.created_at
FROM turn_usage
JOIN turns ON turns.id = turn_usage.turn_id
LEFT JOIN conversations ON conversations.id = turns.conversation_id
ORDER BY turn_usage.created_at, turn_usage.turn_id, turn_usage.seq;

DROP TABLE turn_usage;
`;

const AGENT_CONNECTED_DEFAULT_SQL = `
CREATE TABLE agent_disconnects (
  device_id TEXT NOT NULL REFERENCES devices (id),
  name TEXT NOT NULL,
  disconnected_at TEXT NOT NULL,
  PRIMARY KEY (device_id, name)
);

INSERT OR IGNORE INTO agent_disconnects (device_id, name, disconnected_at)
SELECT agents.device_id, agents.name, agents.checked_at
FROM agents
JOIN devices ON devices.id = agents.device_id
WHERE devices.kind = 'primary' AND agents.connected = 0;

UPDATE agents
SET connected = 1
WHERE connected = 0
  AND device_id IN (SELECT id FROM devices WHERE kind IN ('joined', 'ssh') AND revoked_at IS NULL);
`;

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "phase0_phase1",
    sql: PHASE_0_PHASE_1_SQL,
  },
  {
    version: 2,
    name: "account_error",
    sql: ACCOUNT_ERROR_SQL,
  },
  {
    version: 3,
    name: "turn_runtime",
    sql: TURN_RUNTIME_SQL,
  },
  {
    version: 4,
    name: "connectors",
    sql: CONNECTORS_SQL,
  },
  {
    version: 5,
    name: "entry_skips",
    sql: ENTRY_SKIPS_SQL,
  },
  {
    version: 6,
    name: "chatgpt_account",
    sql: CHATGPT_ACCOUNT_SQL,
    foreignKeys: "off",
  },
  {
    version: 7,
    name: "plugin_skills",
    sql: PLUGIN_SKILLS_SQL,
  },
  {
    version: 8,
    name: "approval_binding",
    sql: APPROVAL_BINDING_SQL,
  },
  {
    version: 9,
    name: "reaction_row",
    sql: REACTION_ROW_SQL,
  },
  {
    version: 10,
    name: "approval_draft",
    sql: APPROVAL_DRAFT_SQL,
  },
  {
    version: 11,
    name: "routines",
    sql: ROUTINES_SQL,
  },
  {
    version: 12,
    name: "connect_card",
    sql: CONNECT_CARD_SQL,
    foreignKeys: "off",
  },
  {
    version: 13,
    name: "team_members",
    sql: TEAM_MEMBERS_SQL,
    foreignKeys: "off",
  },
  {
    version: 14,
    name: "import_sources",
    sql: IMPORT_SOURCES_SQL,
  },
  {
    version: 15,
    name: "workers",
    sql: WORKERS_SQL,
  },
  {
    version: 16,
    name: "import_source_kinds",
    sql: IMPORT_SOURCE_KINDS_SQL,
  },
  {
    version: 17,
    name: "cache_rows",
    sql: CACHE_ROWS_SQL,
  },
  {
    version: 18,
    name: "client_prefs",
    sql: CLIENT_PREFS_SQL,
  },
  {
    version: 19,
    name: "worker_adapter",
    sql: WORKER_ADAPTER_SQL,
  },
  {
    version: 20,
    name: "queue_order",
    sql: QUEUE_ORDER_SQL,
  },
  {
    version: 21,
    name: "pins",
    sql: PINS_SQL,
  },
  {
    version: 22,
    name: "agents",
    sql: AGENTS_SQL,
  },
  {
    version: 23,
    name: "worker_outbox",
    sql: WORKER_OUTBOX_SQL,
  },
  {
    version: 24,
    name: "device_cursors",
    sql: DEVICE_CURSORS_SQL,
  },
  {
    version: 25,
    name: "hooks",
    sql: HOOKS_SQL,
  },
  {
    version: 26,
    name: "worker_model",
    sql: "ALTER TABLE workers ADD COLUMN model TEXT;",
  },
  {
    version: 27,
    name: "skill_loop",
    sql: SKILL_LOOP_SQL,
  },
  {
    version: 28,
    name: "wakes",
    sql: WAKES_SQL,
    foreignKeys: "off",
  },
  {
    version: 29,
    name: "skill_loop_on",
    sql: SKILL_LOOP_ON_SQL,
  },
  {
    version: 30,
    name: "plugin_cwd",
    sql: PLUGIN_CWD_SQL,
  },
  {
    version: 31,
    name: "worker_outbox_rows",
    sql: "ALTER TABLE worker_outbox ADD COLUMN rows TEXT;\nALTER TABLE worker_outbox ADD COLUMN progress TEXT;",
  },
  {
    version: 32,
    name: "full_access",
    sql: FULL_ACCESS_SQL,
  },
  {
    version: 33,
    name: "notes",
    sql: NOTES_SQL,
  },
  {
    version: 34,
    name: "run_card",
    sql: RUN_CARD_SQL,
    foreignKeys: "off",
  },
  {
    version: 35,
    name: "agent_identity",
    sql: "ALTER TABLE agents ADD COLUMN identity TEXT;",
  },
  {
    version: 36,
    name: "documents",
    sql: DOCUMENTS_RENAME_SQL,
    foreignKeys: "off",
  },
  {
    version: 37,
    name: "document_conversation",
    sql: DOCUMENT_CONVERSATION_SQL,
  },
  {
    version: 38,
    name: "task_models",
    sql: "ALTER TABLE bots ADD COLUMN model_tier TEXT;\nALTER TABLE routines ADD COLUMN model_tier TEXT;",
  },
  {
    version: 39,
    name: "approval_created",
    sql: APPROVAL_CREATED_SQL,
  },
  {
    version: 40,
    name: "connection_account",
    sql: "ALTER TABLE connections ADD COLUMN account TEXT;",
  },
  {
    version: 41,
    name: "run_answer",
    sql: "ALTER TABLE routine_runs ADD COLUMN answer TEXT;\nALTER TABLE hook_runs ADD COLUMN answer TEXT;",
  },
  {
    version: 42,
    name: "run_progress",
    sql: "ALTER TABLE routine_runs ADD COLUMN progress TEXT;\nALTER TABLE hook_runs ADD COLUMN progress TEXT;",
  },
  {
    version: 43,
    name: "turn_answer",
    sql: "ALTER TABLE turns ADD COLUMN answer TEXT;\nALTER TABLE turns ADD COLUMN progress TEXT;",
  },
  {
    version: 44,
    name: "device_worker_screens",
    sql: DEVICE_WORKER_SCREENS_SQL,
  },
  {
    version: 45,
    name: "turn_resume",
    sql: TURN_RESUME_SQL,
    foreignKeys: "off",
  },
  {
    version: 46,
    name: "env_settings",
    sql: ENV_SETTINGS_SQL,
  },
  {
    version: 47,
    name: "device_version",
    sql: "ALTER TABLE devices ADD COLUMN version TEXT;",
  },
  {
    version: 48,
    name: "worker_account",
    sql: "ALTER TABLE workers ADD COLUMN account TEXT;",
  },
  {
    version: 49,
    name: "soul",
    sql: SOUL_SQL,
  },
  {
    version: 50,
    name: "handoff",
    sql: HANDOFF_SQL,
  },
  {
    version: 51,
    name: "guidelines_origin",
    sql: "ALTER TABLE connectors ADD COLUMN guidelines_origin TEXT;",
  },
  {
    version: 52,
    name: "handoff_countdown",
    sql: "ALTER TABLE bots ADD COLUMN handoff_countdown INTEGER CHECK (handoff_countdown IN (0, 1));",
  },
  {
    version: 53,
    name: "cursor_is_grok",
    sql: CURSOR_IS_GROK_SQL,
  },
  {
    version: 54,
    name: "device_update_target",
    sql: "ALTER TABLE devices ADD COLUMN update_target TEXT;",
  },
  {
    version: 55,
    name: "device_machine_id",
    sql: `
ALTER TABLE devices ADD COLUMN machine_id TEXT;
CREATE INDEX devices_machine_id ON devices (machine_id) WHERE machine_id IS NOT NULL;
`,
  },
  {
    version: 56,
    name: "quick_conversation",
    sql: QUICK_CONVERSATION_SQL,
    foreignKeys: "off",
  },
  {
    version: 57,
    name: "device_requests",
    sql: "ALTER TABLE devices ADD COLUMN device_requests TEXT;",
  },
  {
    version: 58,
    name: "turn_team",
    sql: "ALTER TABLE turns ADD COLUMN team TEXT CHECK (team IS NULL OR json_valid(team));",
  },
  {
    version: 59,
    name: "web_search",
    sql: WEB_SEARCH_SQL,
  },
  {
    version: 60,
    name: "team_seat",
    sql: TEAM_SEAT_SQL,
    foreignKeys: "off",
  },
  {
    version: 61,
    name: "hot_path_indexes",
    sql: HOT_PATH_INDEXES_SQL,
  },
  {
    version: 62,
    name: "turn_usage",
    sql: TURN_USAGE_SQL,
  },
  {
    version: 63,
    name: "account_identity",
    sql: "ALTER TABLE accounts ADD COLUMN identity TEXT;",
  },
  {
    version: 64,
    name: "connector_icon",
    sql: `
ALTER TABLE connectors ADD COLUMN icon TEXT;
ALTER TABLE connectors ADD COLUMN icon_checked_at TEXT;
`,
  },
  {
    version: 65,
    name: "agent_connected_default",
    sql: AGENT_CONNECTED_DEFAULT_SQL,
  },
  {
    version: 66,
    name: "voice_two_choices",
    sql: `
UPDATE OR IGNORE settings SET key = 'voice.external' WHERE key = 'voice.gpuServer';
INSERT OR IGNORE INTO settings (key, value) SELECT 'voice.notice', '"soniox_removed"' WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'voice.api');
DELETE FROM settings WHERE key IN ('voice.api', 'voice.gpuServer');
`,
  },
  {
    version: 67,
    name: "catch_ups",
    sql: `
CREATE TABLE catch_ups (
  conversation_id TEXT NOT NULL,
  after_seq INTEGER NOT NULL CHECK (after_seq >= 0),
  view TEXT CHECK (view IS NULL OR json_valid(view)),
  dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, after_seq)
);
`,
  },
  {
    version: 68,
    name: "quiet_check_ins_and_routine_failures",
    sql: `
ALTER TABLE bots ADD COLUMN check_in_fingerprint TEXT;
ALTER TABLE bots ADD COLUMN check_in_fired_at TEXT;
ALTER TABLE routines ADD COLUMN failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0);
`,
  },
  {
    version: 69,
    name: "model_usage",
    sql: MODEL_USAGE_SQL,
  },
  {
    version: 70,
    name: "routine_precheck_and_skipped_calls",
    sql: `
ALTER TABLE routines ADD COLUMN precheck TEXT CHECK (precheck IS NULL OR length(precheck) BETWEEN 1 AND 1000);
CREATE TABLE skipped_calls (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('check-in', 'routine')),
  bot_id TEXT NOT NULL,
  routine_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX skipped_calls_created ON skipped_calls (created_at);
`,
  },
  {
    version: 71,
    name: "bot_approval_minutes",
    sql: "ALTER TABLE bots ADD COLUMN approval_minutes INTEGER CHECK (approval_minutes BETWEEN 1 AND 60);",
  },
  {
    version: 72,
    name: "summary_chunks",
    sql: `
CREATE TABLE summary_chunks (
  conversation_id TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, source_hash)
);
`,
  },
  {
    version: 73,
    name: "vault_notes_and_fts",
    sql: `
CREATE TABLE vault_notes (
  rowid INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  version TEXT NOT NULL,
  updated TEXT NOT NULL,
  source TEXT,
  owner_job INTEGER NOT NULL DEFAULT 0,
  tidied_version TEXT,
  uses INTEGER NOT NULL DEFAULT 0,
  last_used TEXT
);
CREATE VIRTUAL TABLE vault_fts USING fts5 (
  title,
  aliases,
  tags,
  terms,
  tokenize = 'unicode61 remove_diacritics 2'
);
`,
  },
  {
    version: 74,
    name: "vault_runs",
    sql: `
CREATE TABLE vault_runs (
  id INTEGER PRIMARY KEY,
  root TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('tidy', 'lint')),
  pid INTEGER NOT NULL,
  started TEXT NOT NULL,
  ended TEXT,
  seen INTEGER NOT NULL DEFAULT 0,
  written INTEGER NOT NULL DEFAULT 0,
  proposals INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE UNIQUE INDEX vault_runs_lock ON vault_runs (root) WHERE ended IS NULL;
CREATE INDEX vault_runs_root ON vault_runs (root, kind, started);
`,
  },
  {
    version: 75,
    name: "vault_ingest",
    sql: `
CREATE TABLE vault_ingest (
  root TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  through_seq INTEGER NOT NULL CHECK (through_seq > 0),
  PRIMARY KEY (root, conversation_id)
);
`,
  },
  {
    version: 76,
    name: "vault_job_version",
    sql: `
ALTER TABLE vault_notes ADD COLUMN job_version TEXT;
UPDATE vault_notes SET job_version = tidied_version WHERE owner_job = 1 OR path IN ('Home.md', 'Index.md');
`,
  },
  {
    version: 77,
    name: "model_usage_vault_tidy",
    sql: `${modelUsageTable("model_usage_v77", MODEL_USAGE_KINDS)}
INSERT INTO model_usage_v77 (id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, created_at)
SELECT id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, created_at FROM model_usage;
DROP TABLE model_usage;
ALTER TABLE model_usage_v77 RENAME TO model_usage;
${MODEL_USAGE_INDEXES}`,
  },
  {
    version: 78,
    name: "vault_vectors",
    sql: `
CREATE TABLE vault_vectors (
  path TEXT NOT NULL,
  chunk INTEGER NOT NULL CHECK (chunk >= 0),
  version TEXT NOT NULL,
  vector BLOB NOT NULL,
  PRIMARY KEY (path, chunk)
);
`,
  },
  {
    version: 79,
    name: "push_tokens",
    sql: `
CREATE TABLE push_tokens (
  device_id TEXT PRIMARY KEY REFERENCES devices (id),
  token TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  topic TEXT NOT NULL,
  preview INTEGER NOT NULL DEFAULT 1 CHECK (preview IN (0, 1)),
  updated_at TEXT NOT NULL
);
`,
  },
  {
    version: 80,
    name: "account_auth",
    sql: `
ALTER TABLE accounts ADD COLUMN auth TEXT;
`,
  },
  {
    version: 81,
    name: "team_post_usage",
    sql: `
ALTER TABLE turns ADD COLUMN team_post_id TEXT;
ALTER TABLE model_usage ADD COLUMN team_post_id TEXT;
CREATE INDEX model_usage_team_post ON model_usage (team_post_id);
`,
  },
  {
    version: 82,
    name: "team_plan_steps",
    sql: `
ALTER TABLE turns ADD COLUMN plan_step TEXT;
ALTER TABLE turns ADD COLUMN needs_input INTEGER NOT NULL DEFAULT 0 CHECK (needs_input IN (0, 1));
CREATE INDEX turns_team_post ON turns (team_post_id);
CREATE INDEX turns_plan_step ON turns (plan_step);
`,
  },
  {
    version: 83,
    name: "bot_designer_storage",
    sql: `
ALTER TABLE bots ADD COLUMN built_in TEXT CHECK (built_in IS NULL OR built_in IN ('designer'));

CREATE TABLE import_signals (
  source TEXT NOT NULL,
  device TEXT NOT NULL,
  created_at TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  PRIMARY KEY (source, device)
);

CREATE TABLE designer_attachments (
  project_key TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  source TEXT NOT NULL,
  device TEXT NOT NULL,
  original_bot_id TEXT,
  attached_at TEXT NOT NULL
);
CREATE INDEX designer_attachments_bot ON designer_attachments (bot_id);

CREATE TABLE designer_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('card', 'quiet', 'error')),
  finding_kind TEXT,
  finding_key TEXT,
  card_message_id TEXT
);
`,
  },
  {
    version: 84,
    name: "soul_changes_designer_source",
    sql: `
CREATE TABLE soul_changes_v84 (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  section TEXT NOT NULL CHECK (section IN ('role', 'in-scope', 'out-of-scope', 'ongoing-work', 'how-i-work', 'outputs')),
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('bot', 'compaction', 'designer', 'draft', 'import', 'revert', 'outside')),
  turn_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'rejected', 'reverted')),
  key TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
INSERT INTO soul_changes_v84 (id, bot_id, section, before, after, source, turn_id, status, key, created_at, decided_at)
SELECT id, bot_id, section, before, after, source, turn_id, status, key, created_at, decided_at FROM soul_changes;
DROP TABLE soul_changes;
ALTER TABLE soul_changes_v84 RENAME TO soul_changes;
CREATE INDEX soul_changes_bot ON soul_changes (bot_id, created_at);
CREATE UNIQUE INDEX soul_changes_key ON soul_changes (bot_id, key) WHERE key IS NOT NULL;
`,
  },
  {
    version: 85,
    name: "model_usage_designer",
    sql: `${modelUsageTable("model_usage_v85", MODEL_USAGE_KINDS)}
ALTER TABLE model_usage_v85 ADD COLUMN team_post_id TEXT;
INSERT INTO model_usage_v85 (id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, team_post_id, created_at)
SELECT id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, team_post_id, created_at FROM model_usage;
DROP TABLE model_usage;
ALTER TABLE model_usage_v85 RENAME TO model_usage;
${MODEL_USAGE_INDEXES}
CREATE INDEX model_usage_team_post ON model_usage (team_post_id);`,
  },
  {
    version: 86,
    name: "two_step_connector_approvals",
    sql: `
ALTER TABLE approvals ADD COLUMN preview_only INTEGER NOT NULL DEFAULT 0 CHECK (preview_only IN (0, 1));

CREATE TABLE connector_previews (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots (id),
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  address TEXT NOT NULL,
  tool TEXT NOT NULL,
  binding TEXT NOT NULL,
  arguments TEXT NOT NULL CHECK (json_valid(arguments)),
  plan TEXT CHECK (plan IS NULL OR json_valid(plan)),
  plan_matches INTEGER NOT NULL DEFAULT 0 CHECK (plan_matches IN (0, 1)),
  approved_at TEXT,
  approval_id TEXT REFERENCES approvals (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX connector_previews_match
  ON connector_previews (conversation_id, address, tool, binding, expires_at);
`,
  },
  {
    version: 87,
    name: "client_prefs_hidden",
    sql: `
CREATE TABLE client_prefs_hidden (
  bot_id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL
);
`,
  },
  {
    version: 88,
    name: "reply_suggestions",
    sql: `
CREATE TABLE reply_suggestions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  after_seq INTEGER NOT NULL,
  bot_id TEXT,
  text TEXT,
  cuts TEXT CHECK (cuts IS NULL OR json_valid(cuts)),
  kind TEXT CHECK (kind IS NULL OR kind IN ('go', 'choice', 'instruction', 'question', 'thanks', 'other')),
  confidence REAL,
  shown_at TEXT,
  used_at TEXT,
  dismissed_at TEXT,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('accepted', 'edited', 'matched', 'ignored', 'dismissed', 'unseen')),
  message_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (conversation_id, after_seq)
);
CREATE INDEX reply_suggestions_conversation ON reply_suggestions (conversation_id, after_seq);
${modelUsageTable("model_usage_v88", MODEL_USAGE_KINDS)}
ALTER TABLE model_usage_v88 ADD COLUMN team_post_id TEXT;
INSERT INTO model_usage_v88 (id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, team_post_id, created_at)
SELECT id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, team_post_id, created_at FROM model_usage;
DROP TABLE model_usage;
ALTER TABLE model_usage_v88 RENAME TO model_usage;
${MODEL_USAGE_INDEXES}
CREATE INDEX model_usage_team_post ON model_usage (team_post_id);
`,
  },
  {
    version: 89,
    name: "model_usage_reply_style",
    sql: `${modelUsageTable("model_usage_v89", MODEL_USAGE_KINDS)}
ALTER TABLE model_usage_v89 ADD COLUMN team_post_id TEXT;
INSERT INTO model_usage_v89 (id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, team_post_id, created_at)
SELECT id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, team_post_id, created_at FROM model_usage;
DROP TABLE model_usage;
ALTER TABLE model_usage_v89 RENAME TO model_usage;
${MODEL_USAGE_INDEXES}
CREATE INDEX model_usage_team_post ON model_usage (team_post_id);`,
  },
  {
    version: 90,
    name: "reply_suggestion_learning",
    sql: `
CREATE INDEX reply_suggestions_kind_learning ON reply_suggestions (kind, outcome, created_at);
CREATE INDEX reply_suggestions_learning ON reply_suggestions (outcome, created_at);
CREATE INDEX reply_suggestions_open ON reply_suggestions (conversation_id) WHERE outcome IS NULL;
`,
  },
  {
    version: 91,
    name: "conversation_reply_suggest",
    sql: `ALTER TABLE conversations ADD COLUMN reply_suggest INTEGER CHECK (reply_suggest IS NULL OR reply_suggest = 0);`,
  },
  {
    version: 92,
    name: "settings_defaults",
    sql: `
INSERT OR IGNORE INTO settings (key, value) VALUES ('resume', 'true');
INSERT OR IGNORE INTO settings (key, value) VALUES ('handoff.afterSeconds', '300');
`,
  },
  {
    version: 93,
    name: "turn_input_message",
    sql: "ALTER TABLE turns ADD COLUMN input_message_id TEXT;",
  },
  {
    version: 94,
    name: "worker_stream_turns",
    sql: WORKER_STREAM_TURNS_SQL,
    foreignKeys: "off",
  },
  {
    version: 95,
    name: "team_route_log",
    sql: `
CREATE TABLE team_route_log (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  post_id TEXT NOT NULL,
  context TEXT NOT NULL CHECK (json_valid(context)),
  attempts TEXT NOT NULL CHECK (json_valid(attempts)),
  backend TEXT NOT NULL CHECK (backend IN ('jev', 'leader', 'rules')),
  roles TEXT NOT NULL CHECK (json_valid(roles)),
  corrections TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(corrections)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX team_route_log_post ON team_route_log (post_id);
CREATE INDEX team_route_log_conversation ON team_route_log (conversation_id, created_at);
CREATE INDEX team_route_log_created ON team_route_log (created_at);
`,
  },
  {
    version: 96,
    name: "team_member_seats",
    sql: `
INSERT INTO conversations (id, bot_id, kind, team_id, created_at)
SELECT
  lower(
    hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
    substr('89ab', 1 + abs(random() % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))
  ),
  team_members.bot_id, 'seat', team_members.conversation_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM team_members
JOIN conversations AS team ON team.id = team_members.conversation_id AND team.kind = 'team'
WHERE NOT EXISTS (
  SELECT 1 FROM conversations AS seat
  WHERE seat.kind = 'seat' AND seat.team_id = team_members.conversation_id AND seat.bot_id = team_members.bot_id
);
`,
  },
  {
    version: 97,
    name: "approval_edit",
    sql: `
ALTER TABLE approvals ADD COLUMN edited INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1));
ALTER TABLE approvals ADD COLUMN observed TEXT CHECK (observed IS NULL OR json_valid(observed));

CREATE TABLE approval_edits (
  approval_id TEXT NOT NULL REFERENCES approvals (id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  result TEXT NOT NULL CHECK (json_valid(result)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (approval_id, key)
);
`,
  },
  {
    version: 98,
    name: "worker_defaults",
    sql: `
CREATE TABLE worker_defaults (
  scope TEXT NOT NULL CHECK (scope IN ('workspace', 'bot')),
  target TEXT NOT NULL,
  engine TEXT,
  model TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, target),
  CHECK (engine IS NOT NULL OR model IS NOT NULL)
);
`,
  },
  {
    version: 99,
    name: "worker_tokens",
    sql: `
CREATE TABLE IF NOT EXISTS worker_tokens (
  worker_id TEXT PRIMARY KEY REFERENCES workers (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS worker_tokens_hash ON worker_tokens (token_hash);
`,
  },
  {
    version: 100,
    name: "command_workers",
    sql: COMMAND_WORKERS_SQL,
    foreignKeys: "off",
  },
  {
    version: 101,
    name: "todos",
    sql: `
CREATE TABLE todos (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 200),
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  source TEXT NOT NULL CHECK (source IN ('home', 'chat', 'brief')),
  created_at TEXT NOT NULL,
  done_at TEXT,
  CHECK ((done = 1 AND done_at IS NOT NULL) OR (done = 0 AND done_at IS NULL))
);
CREATE INDEX todos_date ON todos (date, done, created_at);
CREATE INDEX todos_created ON todos (created_at);
`,
  },
  {
    version: 102,
    name: "worker_transcript_path",
    sql: "ALTER TABLE workers ADD COLUMN transcript_path TEXT;",
  },
  {
    version: 103,
    name: "memory_records",
    sql: `
CREATE TABLE memory_records (
  id TEXT PRIMARY KEY,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'bot', 'team', 'project')),
  scope_ref TEXT NOT NULL,
  bot_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('fact', 'decision', 'preference', 'procedure', 'episode')),
  subject TEXT,
  summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 300),
  detail TEXT CHECK (detail IS NULL OR length(detail) BETWEEN 1 AND 4000),
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json)),
  status TEXT NOT NULL CHECK (status IN ('active', 'pending_review', 'superseded', 'retired', 'expired')),
  retention TEXT NOT NULL CHECK (retention IN ('durable', 'standard', 'volatile')),
  admission TEXT NOT NULL CHECK (admission IN ('auto_safe', 'manual_approved', 'imported', 'compaction')),
  source_conversation_id TEXT,
  source_turn_id TEXT,
  superseded_by TEXT,
  retire_reason TEXT CHECK (retire_reason IS NULL OR retire_reason IN ('no_longer_true', 'superseded', 'user_asked')),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  recall_count INTEGER NOT NULL DEFAULT 0 CHECK (recall_count >= 0),
  last_recalled_at TEXT,
  expires_at TEXT,
  review_due_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_memory_records_scope_status
  ON memory_records (scope_kind, scope_ref, status, updated_at DESC);

CREATE INDEX idx_memory_records_subject
  ON memory_records (scope_kind, scope_ref, subject, created_at DESC)
  WHERE subject IS NOT NULL;

CREATE VIRTUAL TABLE memory_records_fts USING fts5 (
  record_id UNINDEXED,
  subject,
  tags,
  summary,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE memory_prefetch_receipts (
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  query_sha256 TEXT NOT NULL,
  allowlist_json TEXT NOT NULL CHECK (json_valid(allowlist_json)),
  project_status TEXT NOT NULL CHECK (project_status IN ('resolved', 'outside_repo', 'ambiguous_remote')),
  selected_ids_json TEXT NOT NULL CHECK (json_valid(selected_ids_json)),
  rendered_ids_json TEXT NOT NULL CHECK (json_valid(rendered_ids_json)),
  exclusions_json TEXT NOT NULL CHECK (json_valid(exclusions_json)),
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: 104,
    name: "memory_external_sources",
    sql: `
CREATE TABLE memory_external_sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('aside')),
  label TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  root_path TEXT NOT NULL,
  include_json TEXT NOT NULL CHECK (json_valid(include_json)),
  exclude_json TEXT NOT NULL CHECK (json_valid(exclude_json)),
  status TEXT NOT NULL CHECK (status IN ('idle', 'syncing', 'error')),
  last_attempt_at TEXT,
  last_sync_at TEXT,
  last_error TEXT,
  file_count INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  blocked_secret_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_memory_external_sources_device_root
  ON memory_external_sources (device_id, root_path);

CREATE TABLE memory_external_documents (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES memory_external_sources (id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  heading TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
  content_hash TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  mtime TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  updated_at TEXT NOT NULL,
  UNIQUE (source_id, rel_path, ordinal)
);

CREATE INDEX idx_memory_external_documents_source_path
  ON memory_external_documents (source_id, rel_path);

CREATE VIRTUAL TABLE memory_external_fts USING fts5 (
  chunk_id UNINDEXED,
  heading,
  content,
  tokenize = 'unicode61 remove_diacritics 2'
);

ALTER TABLE memory_prefetch_receipts ADD COLUMN external_selected_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE memory_prefetch_receipts ADD COLUMN external_rendered_ids_json TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    version: 105,
    name: "memory_export_targets",
    sql: `
CREATE TABLE memory_export_targets (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  root_path TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'aside',
  status TEXT NOT NULL CHECK (status IN ('idle', 'exporting', 'error')),
  last_attempt_at TEXT,
  last_export_at TEXT,
  last_error TEXT,
  manifest_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_memory_export_targets_device_root
  ON memory_export_targets (device_id, root_path);
`,
  },
  {
    version: 106,
    name: "memory_consolidation",
    sql: `
CREATE TABLE memory_consolidation_runs (
  id TEXT PRIMARY KEY,
  local_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'skipped', 'failed')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  window_start TEXT,
  window_end TEXT,
  source_conversation_ids_json TEXT NOT NULL DEFAULT '[]',
  reviewed_record_ids_json TEXT NOT NULL DEFAULT '[]',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  log_path TEXT,
  undone_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_memory_consolidation_runs_started
  ON memory_consolidation_runs (started_at DESC);

CREATE TABLE memory_consolidation_changes (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES memory_consolidation_runs (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('add', 'merge', 'supersede', 'normalize_date', 'pending_supersede')),
  record_id TEXT NOT NULL,
  related_record_id TEXT,
  source_turn_ids_json TEXT NOT NULL DEFAULT '[]',
  before_json TEXT,
  after_json TEXT,
  applied INTEGER NOT NULL DEFAULT 1 CHECK (applied IN (0, 1)),
  undone_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, seq)
);

CREATE TABLE memory_consolidation_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pid INTEGER NOT NULL,
  started_at TEXT NOT NULL
);

CREATE TABLE memory_records_v106 (
  id TEXT PRIMARY KEY,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'bot', 'team', 'project')),
  scope_ref TEXT NOT NULL,
  bot_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('fact', 'decision', 'preference', 'procedure', 'episode')),
  subject TEXT,
  summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 300),
  detail TEXT CHECK (detail IS NULL OR length(detail) BETWEEN 1 AND 4000),
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json)),
  status TEXT NOT NULL CHECK (status IN ('active', 'pending_review', 'superseded', 'retired', 'expired')),
  retention TEXT NOT NULL CHECK (retention IN ('durable', 'standard', 'volatile')),
  admission TEXT NOT NULL CHECK (admission IN ('auto_safe', 'manual_approved', 'imported', 'compaction', 'consolidation')),
  source_conversation_id TEXT,
  source_turn_id TEXT,
  superseded_by TEXT,
  retire_reason TEXT CHECK (retire_reason IS NULL OR retire_reason IN ('no_longer_true', 'superseded', 'user_asked', 'consolidation_undo')),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  recall_count INTEGER NOT NULL DEFAULT 0 CHECK (recall_count >= 0),
  last_recalled_at TEXT,
  expires_at TEXT,
  review_due_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO memory_records_v106 (
  id, scope_kind, scope_ref, bot_id, kind, subject, summary, detail, tags_json,
  status, retention, admission, source_conversation_id, source_turn_id,
  superseded_by, retire_reason, pinned, recall_count, last_recalled_at,
  expires_at, review_due_at, created_at, updated_at
)
SELECT
  id, scope_kind, scope_ref, bot_id, kind, subject, summary, detail, tags_json,
  status, retention, admission, source_conversation_id, source_turn_id,
  superseded_by, retire_reason, pinned, recall_count, last_recalled_at,
  expires_at, review_due_at, created_at, updated_at
FROM memory_records;

DROP TABLE memory_records;
ALTER TABLE memory_records_v106 RENAME TO memory_records;

CREATE INDEX idx_memory_records_scope_status
  ON memory_records (scope_kind, scope_ref, status, updated_at DESC);

CREATE INDEX idx_memory_records_subject
  ON memory_records (scope_kind, scope_ref, subject, created_at DESC)
  WHERE subject IS NOT NULL;

DROP TABLE memory_records_fts;
CREATE VIRTUAL TABLE memory_records_fts USING fts5 (
  record_id UNINDEXED,
  subject,
  tags,
  summary,
  tokenize = 'unicode61 remove_diacritics 2'
);

INSERT INTO memory_records_fts (rowid, record_id, subject, tags, summary)
SELECT
  rowid,
  id,
  coalesce(subject, ''),
  coalesce((SELECT group_concat(value, ' ') FROM json_each(tags_json)), ''),
  summary
FROM memory_records;

${modelUsageTable("model_usage_v106", MODEL_USAGE_KINDS)}
ALTER TABLE model_usage_v106 ADD COLUMN team_post_id TEXT;
INSERT INTO model_usage_v106 (id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, team_post_id, created_at)
SELECT id, kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, team_post_id, created_at FROM model_usage;
DROP TABLE model_usage;
ALTER TABLE model_usage_v106 RENAME TO model_usage;
${MODEL_USAGE_INDEXES}
CREATE INDEX model_usage_team_post ON model_usage (team_post_id);
`,
  },
  {
    version: 107,
    name: "memory_management_ui",
    foreignKeys: "off",
    sql: `
CREATE TABLE memory_external_sources_v107 (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('aside', 'obsidian', 'folder', 'file')),
  label TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  root_path TEXT NOT NULL,
  include_json TEXT NOT NULL CHECK (json_valid(include_json)),
  exclude_json TEXT NOT NULL CHECK (json_valid(exclude_json)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('idle', 'syncing', 'error')),
  last_attempt_at TEXT,
  last_sync_at TEXT,
  last_error TEXT,
  file_count INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  blocked_secret_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO memory_external_sources_v107 (
  id, kind, label, device_id, root_path, include_json, exclude_json, enabled, status,
  last_attempt_at, last_sync_at, last_error, file_count, chunk_count, blocked_secret_count,
  created_at, updated_at
)
SELECT
  id, kind, label, device_id, root_path, include_json, exclude_json, 1, status,
  last_attempt_at, last_sync_at, last_error, file_count, chunk_count, blocked_secret_count,
  created_at, updated_at
FROM memory_external_sources;

DROP TABLE memory_external_sources;
ALTER TABLE memory_external_sources_v107 RENAME TO memory_external_sources;

CREATE UNIQUE INDEX idx_memory_external_sources_device_root
  ON memory_external_sources (device_id, root_path);

ALTER TABLE memory_consolidation_runs ADD COLUMN trigger TEXT NOT NULL DEFAULT 'schedule' CHECK (trigger IN ('schedule', 'manual'));

CREATE TABLE memory_extraction_runs (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  conversation_id TEXT,
  turn_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  added INTEGER NOT NULL DEFAULT 0,
  retired INTEGER NOT NULL DEFAULT 0,
  capped INTEGER,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_memory_extraction_runs_started
  ON memory_extraction_runs (started_at DESC);
`,
  },
  {
    version: 108,
    name: "model_apply_keys",
    sql: `
CREATE TABLE model_apply_keys (
  key TEXT PRIMARY KEY,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: 109,
    name: "elicitations",
    sql: `
CREATE TABLE elicitations (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  step TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  label TEXT NOT NULL,
  address TEXT NOT NULL,
  tool TEXT NOT NULL,
  message TEXT NOT NULL,
  requested_schema TEXT NOT NULL CHECK (json_valid(requested_schema)),
  state TEXT NOT NULL CHECK (state IN ('pending', 'accepted', 'declined', 'cancelled', 'expired')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT
);

CREATE INDEX elicitations_pending ON elicitations (expires_at) WHERE state = 'pending';
CREATE INDEX elicitations_connection ON elicitations (connection_id);
CREATE INDEX elicitations_connector ON elicitations (connector_id);
CREATE INDEX elicitations_turn ON elicitations (turn_id);
`,
  },
  {
    version: 110,
    name: "handoff_seconds_default",
    sql: `UPDATE settings SET value = '100' WHERE key = 'handoff.afterSeconds' AND value = '300';`,
  },
  {
    version: 111,
    name: "requested_work",
    sql: `
CREATE TABLE work_requests (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  post TEXT,
  reporter TEXT NOT NULL,
  delivered TEXT
);
CREATE TABLE work_items (
  worker TEXT PRIMARY KEY REFERENCES workers(id) ON DELETE CASCADE,
  request TEXT NOT NULL REFERENCES work_requests(id) ON DELETE CASCADE,
  required TEXT NOT NULL,
  dependencies TEXT NOT NULL,
  resource TEXT,
  slots INTEGER NOT NULL,
  dispatch TEXT,
  claimed TEXT,
  run TEXT,
  evidence TEXT,
  alert TEXT
);
CREATE INDEX work_by_request ON work_items(request);
CREATE INDEX work_ready ON work_items(worker) WHERE dispatch IS NOT NULL;
CREATE INDEX work_pending ON work_requests(id) WHERE delivered IS NULL;
CREATE TABLE work_delegations (
  turn TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
  request TEXT NOT NULL REFERENCES work_requests(id) ON DELETE CASCADE,
  assigned TEXT NOT NULL,
  required TEXT,
  warned INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX delegation_by_request ON work_delegations(request);
`,
  },
  {
    version: 112,
    name: "worker_pstack",
    sql: `
ALTER TABLE workers ADD COLUMN without_pstack INTEGER NOT NULL DEFAULT 0 CHECK (without_pstack IN (0, 1));
ALTER TABLE workers ADD COLUMN caller_explicit_skill INTEGER NOT NULL DEFAULT 0 CHECK (caller_explicit_skill IN (0, 1));
ALTER TABLE workers ADD COLUMN pstack TEXT CHECK (pstack IS NULL OR json_valid(pstack));
`,
  },
  {
    version: 113,
    name: "eval_jobs",
    sql: `
CREATE TABLE eval_jobs (
  id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL,
  principal TEXT NOT NULL,
  account_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  destination TEXT NOT NULL,
  baseline_revision TEXT NOT NULL,
  baseline_sha256 TEXT NOT NULL,
  candidate_revision TEXT NOT NULL,
  candidate_sha256 TEXT NOT NULL,
  scoring_revision TEXT NOT NULL,
  pstack_version TEXT NOT NULL,
  pstack_sha256 TEXT NOT NULL,
  max_trials INTEGER NOT NULL CHECK (max_trials >= 0),
  max_steps INTEGER NOT NULL CHECK (max_steps >= 0),
  max_steps_per_trial INTEGER NOT NULL CHECK (max_steps_per_trial >= 0),
  max_probes INTEGER NOT NULL CHECK (max_probes >= 0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'denied', 'expired', 'running', 'completed', 'stopped', 'failed', 'interrupted')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  started_at TEXT,
  finished_at TEXT,
  trials_used INTEGER NOT NULL DEFAULT 0 CHECK (trials_used >= 0),
  steps_used INTEGER NOT NULL DEFAULT 0 CHECK (steps_used >= 0),
  probes_used INTEGER NOT NULL DEFAULT 0 CHECK (probes_used >= 0),
  auth_quota_failures INTEGER NOT NULL DEFAULT 0 CHECK (auth_quota_failures >= 0),
  stop_reason TEXT,
  result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json))
);
CREATE INDEX eval_jobs_state ON eval_jobs (state, expires_at);

CREATE TABLE eval_trials (
  job_id TEXT NOT NULL REFERENCES eval_jobs (id) ON DELETE CASCADE,
  condition TEXT NOT NULL CHECK (condition IN ('baseline', 'candidate')),
  case_id TEXT NOT NULL,
  trial INTEGER NOT NULL CHECK (trial >= 0),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  steps INTEGER NOT NULL DEFAULT 0 CHECK (steps >= 0),
  correct INTEGER NOT NULL DEFAULT 0 CHECK (correct IN (0, 1)),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read INTEGER CHECK (cache_read IS NULL OR cache_read >= 0),
  cache_write INTEGER CHECK (cache_write IS NULL OR cache_write >= 0),
  cost_usd REAL CHECK (cost_usd IS NULL OR cost_usd >= 0),
  guides TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(guides)),
  failure TEXT,
  PRIMARY KEY (job_id, condition, case_id, trial)
);
CREATE INDEX eval_trials_job ON eval_trials (job_id, condition, case_id, trial);
`,
  },
  {
    version: 114,
    name: "dsh_worker_usage",
    sql: `
ALTER TABLE workers ADD COLUMN engine_session_id TEXT;
CREATE TABLE dsh_usage_seen (
  worker TEXT NOT NULL,
  session TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (worker, session, seq)
);
`,
  },
];

const latestMigration = MIGRATIONS.at(-1);
if (latestMigration === undefined) {
  throw new Error("no migrations");
}

export const SCHEMA_VERSION = latestMigration.version;
