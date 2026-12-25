export const planSnapshotSchema = `
  ALTER TABLE app_settings ADD COLUMN avatar TEXT;
  ALTER TABLE plan ADD COLUMN proposedEfforts TEXT;
`
