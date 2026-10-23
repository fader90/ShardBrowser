/** Keep only selected ids that still identify profiles in the current list. */
export function retainExistingProfileSelection(
  selected: ReadonlySet<string>,
  profileIds: readonly string[],
): Set<string> {
  const existing = new Set(profileIds);
  return new Set([...selected].filter((id) => existing.has(id)));
}
