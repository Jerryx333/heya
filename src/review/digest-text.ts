export function clip(value: string, max: number): string {
  const s = value.replace(/^\s{0,3}#{1,6}\s/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max).join('') + `…[截断，原长 ${chars.length}]` : s;
}
