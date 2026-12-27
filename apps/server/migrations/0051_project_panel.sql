-- Panel of a project in the dashboard: a JSON array of cards, checked by
-- endpoints/projects/projectPanel.ts. NULL before the first save.
ALTER TABLE projects ADD COLUMN panel TEXT;
