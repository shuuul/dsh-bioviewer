/**
 * Path helpers shared by the viewer, the agent loops and the trajectory pairer.
 *
 * They are deliberately separator-agnostic: DSH reports Windows paths with
 * backslashes, and a POSIX-only helper silently produces a title with the whole
 * path in it (or a parent directory that does not exist).
 *
 * @module dsh-bioviewer/client/paths
 */

/** The last path segment, for a tab/object title. */
export function baseName(path: string): string {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return at === -1 ? path : path.slice(at + 1);
}

/** The parent directory of a POSIX or Windows path, or `""` when none. */
export function parentDirOf(path: string): string {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (at <= 0) return at === 0 ? "/" : "";
  return path.slice(0, at);
}
