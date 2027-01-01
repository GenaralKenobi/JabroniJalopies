import { Observable } from './store';

/** The problem just reported with Quick Defect, so the home screen can confirm which truck it went to. */
class JustReported extends Observable {
  report: { vehicleId: string; title: string } | undefined;

  show(vehicleId: string, title: string) {
    this.report = { vehicleId, title };
    this.changed();
  }

  clear() {
    this.report = undefined;
    this.changed();
  }
}

export const justReported = new JustReported();
