export const backgroundSourceSchema = `
  ALTER TABLE background ADD COLUMN workItemId TEXT REFERENCES work_item(id) ON DELETE SET NULL;
  UPDATE background SET workItemId = (
    SELECT c.workItemId FROM message m JOIN conversation c ON c.id = m.conversationId
    WHERE m.id = background.sourceMessageId
  ) WHERE author <> 'user' AND sourceMessageId IS NOT NULL;
  CREATE INDEX background_item ON background(workItemId);
`
