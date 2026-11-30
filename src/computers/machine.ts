// A task's `machine` naming one of the owner's computers reached over the relay
// (computers/handoff.ts): `peer:<cloud device id>`. Apart so the router and
// startTask can tell without importing the hand-off.
export const PEER = 'peer:';
export const isPeerMachine = (machine: string | null | undefined): machine is string => !!machine && machine.startsWith(PEER);
export const peerMachine = (device: string) => `${PEER}${device}`;
export const peerOf = (machine: string) => machine.slice(PEER.length);

// `--machine <name>`: the one computer taking tasks whole (mode peer) the name means, by its id or name
// (any case), or by the computer an SSH computer of that name is linked to (computers.json `peer`); else undefined.
export function namedPeer(rows: readonly { id: string; name: string; mode: string }[], ssh: readonly { name: string; peer?: string }[], name: string): string | undefined {
  const link = ssh.find(c => c.name === name)?.peer;
  const wanted = [name, ...link ? [link] : []].map(w => w.toLowerCase());
  const hits = rows.filter(r => r.mode === 'peer' && (wanted.includes(r.id.toLowerCase()) || wanted.includes(r.name.toLowerCase())));
  return hits.length === 1 ? hits[0]!.id : undefined;
}
