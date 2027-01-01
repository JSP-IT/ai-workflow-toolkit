-- An approval whose items are decided one by one. Null: one decision about everything, as before.
-- items: the list as the step gave it. It is never changed, so it stays as the evidence of what was asked.
ALTER TABLE approvals ADD COLUMN items json;
ALTER TABLE approvals ADD COLUMN item_title text;
-- item_fields: [{ name, editable }], the fields in the order in which people see them.
ALTER TABLE approvals ADD COLUMN item_fields json;
-- item_decisions: [{ decision, comment, changes }], one for each item in the same order. Null when nobody has decided.
ALTER TABLE approvals ADD COLUMN item_decisions json;
