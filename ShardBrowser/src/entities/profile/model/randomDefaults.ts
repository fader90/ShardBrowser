/** Shuffle bags avoid consecutive defaults while still using genuine library entries. */
export const PROFILE_COLORS = [
  "#2FCB80", "#12B76A", "#0BA5EC", "#3B82F6", "#724FFF", "#9E5BFF",
  "#E040C8", "#EC4899", "#F04438", "#F97316", "#EAB308", "#84CC16",
];
const previous = new Map<string, string>();
const bags = new Map<string, string[]>();
export function randomDefault(pool: readonly string[], key: string): string {
  const options = [...new Set(pool)];
  if (!options.length) return "";
  let bag = (bags.get(key) ?? []).filter(value => options.includes(value));
  if (!bag.length) {
    bag = [...options];
    for (let index = bag.length - 1; index > 0; index--) {
      const bytes = new Uint32Array(1);
      globalThis.crypto.getRandomValues(bytes);
      const selected = bytes[0] % (index + 1);
      [bag[index], bag[selected]] = [bag[selected], bag[index]];
    }
    if (bag.length > 1 && bag.at(-1) === previous.get(key)) [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]];
  }
  const value = bag.pop()!;
  bags.set(key, bag);
  previous.set(key, value);
  return value;
}
