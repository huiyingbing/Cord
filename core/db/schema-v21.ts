export const lookupSchema = `
  ALTER TABLE engine_session ADD COLUMN rulesHash TEXT;
  ALTER TABLE engine_session ADD COLUMN reads TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE workspace ADD COLUMN lookupVersion INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE plan ADD COLUMN lookupVersion INTEGER NOT NULL DEFAULT 0;

  CREATE TRIGGER lookup_card AFTER UPDATE OF record ON plan WHEN OLD.record <> NEW.record
  BEGIN
    UPDATE plan SET lookupVersion = lookupVersion + 1 WHERE id = NEW.id;
  END;
  CREATE TRIGGER lookup_workspace AFTER UPDATE OF name, folder, goal, deliverTo, format, status, hidden ON workspace
  WHEN (OLD.name, OLD.folder, OLD.goal, OLD.deliverTo, OLD.format, OLD.status, OLD.hidden)
    IS NOT (NEW.name, NEW.folder, NEW.goal, NEW.deliverTo, NEW.format, NEW.status, NEW.hidden)
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = NEW.id;
  END;
  CREATE TRIGGER lookup_record_added AFTER INSERT ON workspace_record WHEN NEW.text <> ''
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = NEW.workspaceId;
  END;
  CREATE TRIGGER lookup_record_changed AFTER UPDATE OF text ON workspace_record WHEN OLD.text <> NEW.text
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = NEW.workspaceId;
  END;
  CREATE TRIGGER lookup_item_added AFTER INSERT ON work_item
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = NEW.workspaceId;
  END;
  CREATE TRIGGER lookup_item_removed AFTER DELETE ON work_item
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = OLD.workspaceId;
  END;
  CREATE TRIGGER lookup_item_changed AFTER UPDATE ON work_item
  WHEN (OLD.title, OLD.description, OLD.position, OLD.engine, OLD.model, OLD.start, OLD.due, OLD.status, OLD.introducedAt)
    IS NOT (NEW.title, NEW.description, NEW.position, NEW.engine, NEW.model, NEW.start, NEW.due, NEW.status, NEW.introducedAt)
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = NEW.workspaceId;
  END;
  CREATE TRIGGER lookup_dependency_added AFTER INSERT ON dependency
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = (SELECT workspaceId FROM work_item WHERE id = NEW.itemId);
  END;
  CREATE TRIGGER lookup_dependency_removed AFTER DELETE ON dependency
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = (SELECT workspaceId FROM work_item WHERE id = OLD.itemId);
  END;
  CREATE TRIGGER lookup_progress AFTER INSERT ON progress
  WHEN NEW.text IS NOT (SELECT text FROM progress WHERE workItemId = NEW.workItemId AND seq < NEW.seq ORDER BY seq DESC LIMIT 1)
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = (SELECT workspaceId FROM work_item WHERE id = NEW.workItemId);
  END;
  CREATE TRIGGER lookup_file AFTER INSERT ON artifact
  BEGIN
    UPDATE workspace SET lookupVersion = lookupVersion + 1 WHERE id = (SELECT workspaceId FROM work_item WHERE id = NEW.workItemId);
  END;
`
