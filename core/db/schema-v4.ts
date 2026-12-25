export const workItemStartSchema = `
  ALTER TABLE work_item ADD COLUMN start TEXT;

  UPDATE plan SET
    proposed = (
      SELECT json_set(plan.proposed, '$.items', json_group_array(json_insert(value, '$.start', NULL) ORDER BY key))
      FROM json_each(plan.proposed, '$.items')
    ),
    draft = (
      SELECT json_set(plan.draft, '$.items', json_group_array(json_insert(value, '$.start', NULL) ORDER BY key))
      FROM json_each(plan.draft, '$.items')
    );
`
