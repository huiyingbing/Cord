export const runOutputSchema = `
  ALTER TABLE run ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';

  CREATE TABLE file_change (
    seq INTEGER PRIMARY KEY,
    runId TEXT NOT NULL REFERENCES run(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    fromPath TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('add', 'edit', 'delete')),
    added INTEGER NOT NULL,
    removed INTEGER NOT NULL,
    used INTEGER NOT NULL,
    omitted INTEGER NOT NULL,
    UNIQUE (runId, path)
  );

  CREATE TABLE file_change_part (
    seq INTEGER PRIMARY KEY,
    fileId INTEGER NOT NULL REFERENCES file_change(seq) ON DELETE CASCADE,
    lines TEXT NOT NULL
  );
  CREATE INDEX parts_by_file ON file_change_part(fileId, seq);
`
