export const reminderSchema = `
  CREATE TABLE reminder (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    workspaceId TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    workItemId TEXT REFERENCES work_item(id) ON DELETE CASCADE,
    messageId TEXT NOT NULL UNIQUE REFERENCES message(id),
    kind TEXT NOT NULL CHECK (kind IN ('due', 'next', 'deliver')),
    due TEXT,
    coversNext INTEGER NOT NULL CHECK (coversNext IN (0, 1)),
    createdAt INTEGER NOT NULL,
    actedAt INTEGER,
    CHECK ((kind = 'deliver') = (workItemId IS NULL)),
    CHECK ((kind = 'due') = (due IS NOT NULL))
  );
  CREATE UNIQUE INDEX reminder_due ON reminder(workItemId, due) WHERE due IS NOT NULL;
  CREATE UNIQUE INDEX reminder_next ON reminder(workItemId) WHERE coversNext = 1;
  CREATE UNIQUE INDEX reminder_deliver ON reminder(workspaceId) WHERE kind = 'deliver';

  CREATE TABLE overview_reminder (
    workspaceId TEXT PRIMARY KEY NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    pending INTEGER NOT NULL CHECK (pending IN (0, 1)),
    text TEXT NOT NULL,
    action TEXT NOT NULL,
    alertKey TEXT,
    alertText TEXT
  );
`
