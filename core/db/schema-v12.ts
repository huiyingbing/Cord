export const userSettingsSchema = `
  ALTER TABLE app_settings ADD COLUMN userName TEXT NOT NULL DEFAULT '';
  ALTER TABLE app_settings ADD COLUMN workDefaults TEXT NOT NULL DEFAULT '{}';

  CREATE TABLE quota_notice (
    engine TEXT NOT NULL,
    kind TEXT NOT NULL,
    resetsAt INTEGER,
    PRIMARY KEY (engine, kind)
  );
`
