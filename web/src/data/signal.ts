import { Observable } from './store';

const ANSWER_MS = 5000;
const RETRY_MS = 20_000;

/**
 * Whether the phone can really reach the website. An iPhone can say it's online in Airplane Mode,
 * so this also asks the website for a tiny answer: when it's opened, when it's returned to, and
 * then every 20 seconds until an answer comes.
 */
class Signal extends Observable {
  private answered = true;
  private wasOnline = navigator.onLine;
  private checking?: Promise<boolean>;
  private retry?: ReturnType<typeof setTimeout>;

  get online() { return navigator.onLine && this.answered; }

  start() {
    window.addEventListener('online', () => { this.update(); void this.check(); });
    window.addEventListener('offline', () => this.update());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.check();
    });
    void this.check();
  }

  /** Asks now. Resolves to whether there's signal. */
  check(): Promise<boolean> {
    this.checking ??= this.ask().then((answered) => {
      this.checking = undefined;
      this.answered = answered;
      this.update();
      clearTimeout(this.retry);
      if (!answered) {
        this.retry = setTimeout(() => { if (document.visibilityState === 'visible') void this.check(); }, RETRY_MS);
      }
      return this.online;
    });
    return this.checking;
  }

  private async ask(): Promise<boolean> {
    if (!navigator.onLine) return false;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), ANSWER_MS);
    try {
      // The saved copy of the website never answers for this file (see sw/sw.js).
      await fetch('/sw.js?check', { method: 'HEAD', cache: 'no-store', signal: stop.signal });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private update() {
    if (this.online === this.wasOnline) return;
    this.wasOnline = this.online;
    this.changed();
  }
}

export const signal = new Signal();
