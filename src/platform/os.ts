export const isDarwin = process.platform === 'darwin';
export const isWindows = process.platform === 'win32';
// Filesystem Unix socket paths must leave room for the terminating NUL.
export const unixSocketPathMaxBytes = process.platform === 'darwin' ? 103 : 107;
