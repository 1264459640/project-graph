/**
 * 尾帧节流：间隔内只保留最新值，到点发送最后一份数据。
 * 用于光标、视口和拖拽预览，避免高频事件丢尾帧或刷爆连接。
 */
export class LatestThrottle<T> {
  private hasLatest = false;
  private latest!: T;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSentAt = -Infinity;

  constructor(
    private readonly intervalMs: number,
    private readonly send: (value: T) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  push(value: T) {
    this.latest = value;
    this.hasLatest = true;
    if (this.timer) return;
    const elapsed = this.now() - this.lastSentAt;
    if (elapsed >= this.intervalMs) {
      this.flush();
      return;
    }
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.flush();
      },
      Math.max(0, this.intervalMs - elapsed),
    );
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.hasLatest) return;
    const value = this.latest;
    this.hasLatest = false;
    this.lastSentAt = this.now();
    this.send(value);
  }

  cancel() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.hasLatest = false;
  }
}
