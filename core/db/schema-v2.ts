export const conversationSchema = `
  CREATE TABLE app_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    defaultFolder TEXT
  );
  INSERT INTO app_settings (singleton) VALUES (1);

  CREATE TABLE conversation (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    config TEXT NOT NULL,
    createdAt INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX one_assistant ON conversation(kind) WHERE kind = 'assistant';

  CREATE TABLE engine_session (
    conversationId TEXT NOT NULL REFERENCES conversation(id),
    engine TEXT NOT NULL,
    sessionId TEXT NOT NULL,
    PRIMARY KEY (conversationId, engine)
  );

  CREATE TABLE run (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversationId TEXT NOT NULL REFERENCES conversation(id),
    engine TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT,
    approvalMode TEXT NOT NULL,
    attempt INTEGER NOT NULL CHECK (attempt > 0),
    status TEXT NOT NULL CHECK (status IN ('running', 'stopping', 'stopped', 'completed', 'failed', 'interrupted')),
    errorKind TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER
  );
  CREATE INDEX run_history ON run(conversationId, seq);
  CREATE UNIQUE INDEX one_active_run ON run(conversationId) WHERE status IN ('running', 'stopping');

  CREATE TABLE message (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversationId TEXT NOT NULL REFERENCES conversation(id),
    author TEXT NOT NULL CHECK (author IN ('user', 'agent')),
    text TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    delivery TEXT CHECK (delivery IN ('queued', 'sent')),
    runId TEXT UNIQUE REFERENCES run(id),
    CHECK ((author = 'user' AND delivery IS NOT NULL AND runId IS NULL)
        OR (author = 'agent' AND delivery IS NULL AND runId IS NOT NULL))
  );
  CREATE INDEX message_history ON message(conversationId, seq);
  CREATE INDEX message_queue ON message(conversationId, seq) WHERE delivery = 'queued';

  CREATE TABLE run_input (
    runId TEXT NOT NULL REFERENCES run(id),
    position INTEGER NOT NULL,
    messageId TEXT NOT NULL REFERENCES message(id),
    PRIMARY KEY (runId, position),
    UNIQUE (runId, messageId)
  );

  CREATE TABLE run_tool (
    runId TEXT NOT NULL REFERENCES run(id),
    toolCallId TEXT NOT NULL,
    name TEXT NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
    PRIMARY KEY (runId, toolCallId)
  );

  CREATE TABLE approval (
    runId TEXT NOT NULL REFERENCES run(id),
    requestId TEXT NOT NULL,
    request TEXT,
    PRIMARY KEY (runId, requestId)
  );
`
