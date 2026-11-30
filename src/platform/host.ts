import { isWindows } from './os.ts';
// The host platform for code that needs more than isWindows. Kept out of os.ts: tests that stand in for
// Windows replace os.ts with only isWindows, so callers combine the two (see agents/connectors.ts).
export const hostPlatform: NodeJS.Platform = process.platform;
// macOS, combined with isWindows so a test standing in for Windows never sees darwin.
export const isDarwin = !isWindows && hostPlatform === 'darwin';
