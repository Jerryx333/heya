// 供应商启动工作共用期限；超时后不允许继续写配置或启动下一条钥匙串命令。
export class ProviderDeadline {
  readonly controller = new AbortController();
  private readonly timer?: ReturnType<typeof setTimeout>;
  private readonly source?: AbortSignal;
  private readonly abort = () => this.controller.abort();
  constructor(limit: number | AbortSignal = 10_000, timeoutWithSignal = false) {
    if (typeof limit !== 'number') {
      this.source = limit;
      if (limit.aborted) this.abort();
      else limit.addEventListener('abort', this.abort, { once: true });
      if (!timeoutWithSignal) return;
    }
    const timeoutMs = typeof limit === 'number' ? limit : 10_000;
    this.timer = setTimeout(() => this.controller.abort(), Math.max(0, Math.min(10_000, timeoutMs)));
    if (timeoutMs <= 0) this.controller.abort();
  }
  async run<T>(work: () => Promise<T>): Promise<T> {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    let abort!: () => void;
    try {
      return await Promise.race([work(), new Promise<never>((_, reject) => {
        abort = () => reject(new Error('供应商初始化超过 10 秒，请重试'));
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      })]);
    } finally { signal.removeEventListener('abort', abort); }
  }
  close(): void {
    clearTimeout(this.timer);
    this.source?.removeEventListener('abort', this.abort);
    this.abort();
  }
}
