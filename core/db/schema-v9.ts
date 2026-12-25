export const assistantHandoffSchema = `
  CREATE TABLE pending_handoff (
    seq INTEGER PRIMARY KEY,
    conversationId TEXT NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
    handoff TEXT NOT NULL
  );
`
