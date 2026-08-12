-- `projects.path` cannot be unique: the Claude Code directory munge replaces
-- every non-alphanumeric RUN with a single `-`, so `~/p/a-b` and `~/p/a--b`
-- munge to different ids but dot to the same path. The id (the munged dir) is
-- the real key; the path is display and rollup data. A non-unique index still
-- serves the DESCENDANT_OF prefix lookups.
alter table projects drop constraint projects_path_key;
create index projects_path_idx on projects (path);
