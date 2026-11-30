// Full line comparison for the bounded (4000 code point) habits document.
// LCS keeps unchanged lines out while retaining duplicate and reordered lines.
export function habitsDiff(before: string, after: string): string {
  const lines = (text: string) => text ? text.replace(/\n$/, '').split('\n') : [];
  const old = lines(before), next = lines(after);
  const lengths = Array.from({ length: old.length + 1 }, () => new Uint16Array(next.length + 1));
  for (let i = old.length - 1; i >= 0; i--) for (let j = next.length - 1; j >= 0; j--)
    lengths[i]![j] = old[i] === next[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  const result: string[] = [];
  let i = 0, j = 0;
  while (i < old.length || j < next.length) {
    if (i < old.length && j < next.length && old[i] === next[j]) { i++; j++; }
    else if (i < old.length && (j === next.length || lengths[i + 1]![j]! >= lengths[i]![j + 1]!)) result.push(`- ${old[i++]}`);
    else result.push(`+ ${next[j++]}`);
  }
  return result.join('\n');
}
