import { gatesFor, productionNode, type Areas } from '../deploy/check.ts';
import { MergeRefused } from './errors.ts';

export function mergeGates(manifest: string): string[][] {
  const script = JSON.parse(manifest).scripts?.typecheck;
  if (typeof script !== 'string') throw new MergeRefused('缺少 typecheck 门槛');
  const checks = script.split('&&').map(step => {
    const words = step.trim().split(/\s+/);
    if (words[0] === 'tsc' && words.slice(1).every(word => /^--[a-zA-Z]+$/.test(word))) {
      return [productionNode, 'node_modules/typescript/bin/tsc', ...words.slice(1)];
    }
    if (words.length === 2 && words[0] === 'node' && /^[\w/-]+\.(?:[cm]?js|ts)$/.test(words[1])) {
      return [productionNode, words[1]];
    }
    throw new MergeRefused('无法拆分 typecheck 门槛');
  });
  return [...checks, [productionNode, 'scripts/test.mjs', '-j', '1'], ['go', 'test', '-json', '-count=1', '-p', '1', './...']];
}

export function isFullNodeGate(gate: string[]) {
  return gate[0] === productionNode && gate[1] === 'scripts/test.mjs' && gate.length === 4;
}

export function limitMergeGates(gates: string[][], areas: Areas, files: string[]) {
  const [, focused] = gatesFor(areas, files);
  return gates.flatMap(gate => {
    if (gate[0] === productionNode && gate[1] === 'scripts/test.mjs') return focused!.length > 4 ? [focused!] : [];
    if (gate[0] === 'go' && !areas.mac) return [];
    return [gate];
  });
}
