import { createHash, randomBytes } from 'node:crypto';

// Return the plaintext only to the caller; persist hashAgentToken(token), never token.
export function generateAgentToken(): string { return randomBytes(32).toString('hex'); }
export function hashAgentToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }
