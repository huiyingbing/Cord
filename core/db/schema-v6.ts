export const handoffSchema = `
  ALTER TABLE work_item ADD COLUMN introducedAt INTEGER;
  ALTER TABLE run ADD COLUMN handoff TEXT;

  CREATE TABLE progress (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    workItemId TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    author TEXT NOT NULL CHECK (author IN ('user', 'assistant', 'codex', 'claude_code')),
    sourceMessageId TEXT REFERENCES message(id) ON DELETE SET NULL,
    createdAt INTEGER NOT NULL
  );
  CREATE INDEX progress_order ON progress(workItemId, seq);
  CREATE INDEX progress_source ON progress(sourceMessageId);

  CREATE TABLE artifact (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    workItemId TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
    runId TEXT REFERENCES run(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL,
    UNIQUE (workItemId, path)
  );
  CREATE INDEX artifact_order ON artifact(workItemId, seq);
  CREATE INDEX artifact_run ON artifact(runId);

  CREATE TABLE sent_question (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    workItemId TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
    runId TEXT NOT NULL REFERENCES run(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    enteredAt INTEGER
  );
  CREATE INDEX question_order ON sent_question(workItemId, seq);
  CREATE INDEX question_run ON sent_question(runId);
`
