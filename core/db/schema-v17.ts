export const deliverySchema = `
  ALTER TABLE message ADD COLUMN signedOut TEXT;
  ALTER TABLE run ADD COLUMN hasSession INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX input_by_message ON run_input(messageId, runId);

  CREATE TABLE run_topic (
    runId TEXT NOT NULL REFERENCES run(id) ON DELETE CASCADE,
    sourceId TEXT NOT NULL REFERENCES run(id) ON DELETE CASCADE,
    PRIMARY KEY (sourceId, runId)
  );
  CREATE INDEX topic_by_run ON run_topic(runId);

  UPDATE run SET hasSession = 1 WHERE EXISTS (
    SELECT 1 FROM engine_session s WHERE s.conversationId = run.conversationId AND s.engine = run.engine
  );
  INSERT INTO run_topic(runId, sourceId)
    SELECT r.id, coalesce((
      SELECT first.id FROM run first WHERE first.conversationId = r.conversationId
        AND first.seq <= r.seq AND first.attempt = 1 AND first.handoff = r.handoff
      ORDER BY first.seq DESC LIMIT 1
    ), r.id)
    FROM run r JOIN conversation c ON c.id = r.conversationId
    WHERE c.kind = 'assistant' AND json_type(CASE WHEN json_valid(r.handoff) THEN r.handoff END, '$.topic') = 'text';
`
