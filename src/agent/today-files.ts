import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';

// 总览独立的有界增量缓存。仅缓存去正文的解析状态；文件每次读完即关闭。
type State = { ino: number; size: number; mtime: number; partial: Buffer; data: unknown; bytes: number; issues: Set<string> };
export class TodayFiles {
  private files = new Map<string, State>();
  private known = new Set<string>();
  private bytes = 0;
  private readBytes = 0; // 累计实际读取字节，clear 不清零，供诊断增量读取是否生效。
  readonly maxBytes: number;
  readonly maxFiles: number;
  constructor(maxBytes = 16 * 1024 * 1024, maxFiles = 256) { this.maxBytes = maxBytes; this.maxFiles = maxFiles; }
  // keepKnown：同一天里窗口原点挪动（peer 校时）只丢解析缓存，仍记得今天读过哪些文件，读过后消失照样报不完整。
  clear(keepKnown = false): void { this.files.clear(); if (!keepKnown) this.known.clear(); this.bytes = 0; }
  stats(): { files: number; bytes: number; readBytes: number } { return { files: this.files.size, bytes: this.bytes, readBytes: this.readBytes }; }

  async read<T>(path: string, fresh: () => T, line: (state: T, value: unknown) => void,
    issues: Set<string>, optional = false): Promise<T | undefined> {
    let state = this.files.get(path);
    if (!this.known.has(path) && this.known.size >= this.maxFiles) { issues.add('file-limit'); return; }
    let fd;
    try {
      fd = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      const stat = await fd.stat();
      if (!stat.isFile()) throw new Error('not-file');
      this.known.add(path);
      if (state && (stat.ino !== state.ino || stat.size < state.size || (stat.size === state.size && stat.mtimeMs !== state.mtime))) {
        this.bytes -= state.bytes; this.files.delete(path); state = undefined;
      }
      if (!state) {
        state = { ino: stat.ino, size: 0, mtime: stat.mtimeMs, partial: Buffer.alloc(0), data: fresh(), bytes: 0, issues: new Set() };
        this.files.set(path, state);
      }
      while (state.size < stat.size) {
        const buffer = Buffer.alloc(Math.min(256 * 1024, stat.size - state.size));
        const { bytesRead } = await fd.read(buffer, 0, buffer.length, state.size);
        this.readBytes += bytesRead;
        if (!bytesRead) { state.issues.add('file-short-read'); break; }
        state.size += bytesRead;
        const chunk = Buffer.concat([state.partial, buffer.subarray(0, bytesRead)]);
        let start = 0, end;
        while ((end = chunk.indexOf(10, start)) !== -1) {
          if (end > start) {
            try { line(state.data as T, JSON.parse(chunk.toString('utf8', start, end))); }
            catch { state.issues.add('invalid-record'); }
          }
          start = end + 1;
        }
        state.partial = Buffer.from(chunk.subarray(start));
        // 两字节字符串 + 对象/数组开销的保守预算；不保留原始 JSON 行。
        const bytes = JSON.stringify(state.data).length * 2 + state.partial.length + 1024;
        this.bytes += bytes - state.bytes; state.bytes = bytes;
        if (this.bytes > this.maxBytes) {
          this.bytes -= state.bytes; this.files.delete(path); issues.add('cache-limit'); return;
        }
        await setImmediate();
      }
      state.mtime = stat.mtimeMs;
      if (state.partial.length) issues.add('partial-record');
      for (const issue of state.issues) issues.add(issue);
      return state.data as T;
    } catch (error) {
      if (state) { this.bytes -= state.bytes; this.files.delete(path); }
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      // optional 只用于账本。对话文件可只存在于远端，但本日读过后消失仍报错。
      if (!optional && missing && !this.known.has(path)) issues.add('transcript-missing');
      else if (!(optional && !this.known.has(path) && missing)) issues.add('file-unreadable');
      return undefined;
    } finally { await fd?.close(); }
  }
}
