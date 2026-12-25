export const planRecordSchema = `
  ALTER TABLE plan ADD COLUMN record TEXT NOT NULL DEFAULT '';
`
