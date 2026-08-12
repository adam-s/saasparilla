// Munged Claude Code project dir → the three project fields.
// `-Users-adamsohn-Projects-saasparilla` is an absolute path with every
// non-alphanumeric run replaced by `-`, so the mapping back is lossy for
// names containing dashes; we keep the munged id as the primary key and
// derive path/name for display only.

export interface ProjectIdentity {
  id: string;
  path: string; // dotted: Users.adamsohn.Projects.saasparilla
  name: string; // leaf: saasparilla
}

export function projectFromDirName(dirName: string): ProjectIdentity {
  const segments = dirName.split("-").filter((s) => s.length > 0);
  const path = segments.join(".");
  return {
    id: dirName,
    path: path === "" ? dirName : path,
    name: segments[segments.length - 1] ?? dirName,
  };
}
