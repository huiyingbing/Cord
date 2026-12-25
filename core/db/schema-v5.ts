export const workItemSessionSchema = `
  ALTER TABLE conversation ADD COLUMN workItemId TEXT REFERENCES work_item(id) ON DELETE CASCADE
    CHECK ((kind = 'work_item') = (workItemId IS NOT NULL));
  CREATE UNIQUE INDEX one_item_session ON conversation(workItemId) WHERE workItemId IS NOT NULL;

  ALTER TABLE message RENAME TO message_v4;
  ALTER TABLE run_input RENAME TO run_input_v4;
  CREATE TABLE message (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversationId TEXT NOT NULL REFERENCES conversation(id),
    author TEXT NOT NULL CHECK (author IN ('user', 'agent', 'assistant', 'note')),
    text TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    delivery TEXT CHECK (delivery IN ('queued', 'sent')),
    runId TEXT UNIQUE REFERENCES run(id),
    kind TEXT CHECK (kind IN ('joined', 'event')),
    CHECK ((author = 'note') = (kind IS NOT NULL)),
    CHECK ((author = 'user' AND delivery IS NOT NULL AND runId IS NULL)
        OR (author = 'agent' AND delivery IS NULL AND runId IS NOT NULL)
        OR (author IN ('assistant', 'note') AND delivery IS NULL AND runId IS NULL))
  );
  INSERT INTO message (seq, id, conversationId, author, text, createdAt, delivery, runId)
    SELECT seq, id, conversationId, author, text, createdAt, delivery, runId FROM message_v4;
  CREATE TABLE run_input (
    runId TEXT NOT NULL REFERENCES run(id),
    position INTEGER NOT NULL,
    messageId TEXT NOT NULL REFERENCES message(id),
    PRIMARY KEY (runId, position),
    UNIQUE (runId, messageId)
  );
  INSERT INTO run_input SELECT runId, position, messageId FROM run_input_v4;
  DROP TABLE run_input_v4;
  DROP TABLE message_v4;
  CREATE INDEX message_history ON message(conversationId, seq);
  CREATE INDEX message_queue ON message(conversationId, seq) WHERE delivery = 'queued';

  CREATE TRIGGER delete_item_session BEFORE DELETE ON conversation WHEN OLD.kind = 'work_item'
  BEGIN
    DELETE FROM run_input WHERE runId IN (SELECT id FROM run WHERE conversationId = OLD.id);
    DELETE FROM approval WHERE runId IN (SELECT id FROM run WHERE conversationId = OLD.id);
    DELETE FROM run_tool WHERE runId IN (SELECT id FROM run WHERE conversationId = OLD.id);
    DELETE FROM message WHERE conversationId = OLD.id;
    DELETE FROM run WHERE conversationId = OLD.id;
    DELETE FROM engine_session WHERE conversationId = OLD.id;
  END;

  CREATE TABLE background (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    workspaceId TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    author TEXT NOT NULL CHECK (author IN ('user', 'codex', 'claude_code')),
    sourceMessageId TEXT REFERENCES message(id) ON DELETE SET NULL,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL
  );
  CREATE INDEX background_order ON background(workspaceId, seq);
  CREATE INDEX background_source ON background(sourceMessageId);
`
