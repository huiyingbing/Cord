export const usageSchema = `
  ALTER TABLE app_settings ADD COLUMN usageInstallId TEXT;

  ALTER TABLE plan ADD COLUMN proposedCount INTEGER;
  UPDATE plan SET proposedCount = (
    SELECT count(*) FROM json_each(plan.proposed, '$.items') row
    WHERE NOT EXISTS (
      SELECT 1 FROM work_item WHERE workspaceId = plan.workspaceId AND id = json_extract(row.value, '$.key')
    )
  ) WHERE status = 'open';

  CREATE TABLE usage_record (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    at INTEGER NOT NULL,
    installId TEXT NOT NULL,
    appVersion TEXT NOT NULL,
    workspaceId TEXT,
    workItemId TEXT,
    data TEXT NOT NULL,
    event TEXT GENERATED ALWAYS AS (json_extract(data, '$.event')) VIRTUAL
  );
  CREATE INDEX usage_time ON usage_record(at);
  CREATE INDEX usage_event ON usage_record(event, workspaceId, at);
`
