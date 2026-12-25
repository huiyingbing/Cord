export const workspaceSchema = `
  ALTER TABLE message RENAME TO message_v2;
  ALTER TABLE run_input RENAME TO run_input_v2;
  CREATE TABLE message (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversationId TEXT NOT NULL REFERENCES conversation(id),
    author TEXT NOT NULL CHECK (author IN ('user', 'agent', 'assistant')),
    text TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    delivery TEXT CHECK (delivery IN ('queued', 'sent')),
    runId TEXT UNIQUE REFERENCES run(id),
    CHECK ((author = 'user' AND delivery IS NOT NULL AND runId IS NULL)
        OR (author = 'agent' AND delivery IS NULL AND runId IS NOT NULL)
        OR (author = 'assistant' AND delivery IS NULL AND runId IS NULL))
  );
  INSERT INTO message SELECT seq, id, conversationId, author, text, createdAt, delivery, runId FROM message_v2;
  CREATE TABLE run_input (
    runId TEXT NOT NULL REFERENCES run(id),
    position INTEGER NOT NULL,
    messageId TEXT NOT NULL REFERENCES message(id),
    PRIMARY KEY (runId, position),
    UNIQUE (runId, messageId)
  );
  INSERT INTO run_input SELECT runId, position, messageId FROM run_input_v2;
  DROP TABLE run_input_v2;
  DROP TABLE message_v2;
  CREATE INDEX message_history ON message(conversationId, seq);
  CREATE INDEX message_queue ON message(conversationId, seq) WHERE delivery = 'queued';

  ALTER TABLE app_settings ADD COLUMN customInstructions TEXT NOT NULL DEFAULT '';
  CREATE TABLE user_memory (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    text TEXT NOT NULL DEFAULT '',
    updatedAt INTEGER
  );
  INSERT INTO user_memory (singleton) VALUES (1);

  CREATE TABLE workspace (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    folder TEXT NOT NULL,
    goal TEXT NOT NULL,
    deliverTo TEXT NOT NULL,
    format TEXT NOT NULL,
    deadline TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'delivered')),
    pinned INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    createdAt INTEGER NOT NULL,
    deliveredAt INTEGER
  );
  CREATE TABLE work_item (
    id TEXT PRIMARY KEY NOT NULL,
    workspaceId TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    engine TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT,
    due TEXT,
    priority TEXT NOT NULL CHECK (priority IN ('high', 'medium', 'low')),
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done')),
    createdAt INTEGER NOT NULL
  );
  CREATE INDEX item_order ON work_item(workspaceId, position);
  CREATE TABLE dependency (
    itemId TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
    dependsOn TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (itemId, dependsOn),
    CHECK (itemId <> dependsOn)
  );
  CREATE INDEX dependency_target ON dependency(dependsOn);

  CREATE TABLE plan (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversationId TEXT NOT NULL REFERENCES conversation(id),
    runId TEXT NOT NULL REFERENCES run(id),
    workspaceId TEXT REFERENCES workspace(id) ON DELETE SET NULL,
    proposed TEXT NOT NULL,
    draft TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied')),
    createdAt INTEGER NOT NULL,
    appliedAt INTEGER
  );
  CREATE INDEX plan_history ON plan(conversationId, seq);
  CREATE INDEX plan_workspace ON plan(workspaceId);
  CREATE TABLE activity (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    workspaceId TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    workItemId TEXT REFERENCES work_item(id) ON DELETE SET NULL,
    actor TEXT NOT NULL,
    text TEXT NOT NULL,
    createdAt INTEGER NOT NULL
  );
  CREATE INDEX activity_history ON activity(workspaceId, seq);
`
