export const workspaceRecordSchema = `
  ALTER TABLE workspace DROP COLUMN deadline;
  UPDATE plan SET proposed = json_remove(proposed, '$.deadline'), draft = json_remove(draft, '$.deadline');

  CREATE TABLE workspace_record (
    workspaceId TEXT PRIMARY KEY NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    text TEXT NOT NULL DEFAULT '',
    updatedAt INTEGER NOT NULL,
    pendingSignatures TEXT
  );
  INSERT INTO workspace_record (workspaceId, updatedAt, pendingSignatures)
    SELECT b.workspaceId, max(b.updatedAt), json_group_array(json_object(
      'text', b.text, 'author', b.author, 'title', i.title, 'createdAt', b.createdAt
    ) ORDER BY b.seq)
    FROM background b LEFT JOIN work_item i ON i.id = b.workItemId GROUP BY b.workspaceId;
  DROP TABLE background;

  DROP INDEX reminder_due;
  CREATE INDEX reminder_due ON reminder(workItemId, createdAt) WHERE kind = 'due';
`
