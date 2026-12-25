export const messageFilesSchema = `
  ALTER TABLE message ADD COLUMN files TEXT NOT NULL DEFAULT '[]';
`
