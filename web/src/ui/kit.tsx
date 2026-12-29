import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useBlocker, useNavigate, type NavigateOptions, type To } from 'react-router-dom';
import { errors, loadingProblems, notices, useObservable } from '../data/store';
import { Icon, type IconName } from './icons';
import { session } from '../data/session';
import type { FleetStore } from '../data/fleet';
import { hasUnsentChanges, whenSent } from '../data/offline';
import { photoQueue } from '../data/photos';

/**
 * Like useNavigate, but "back" (-1) goes to the home screen when there's no earlier page
 * inside the website (e.g. a page opened from a bookmark or reloaded). Otherwise going back
 * would leave the website, and a save started just before could be lost.
 */
export function useSafeNavigate() {
  const navigate = useNavigate();
  return useCallback((to: To | number, options?: NavigateOptions) => {
    if (typeof to === 'number') {
      const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
      if (to < 0 && idx + to < 0) navigate('/', { replace: true });
      else navigate(to);
    } else {
      navigate(to, options);
    }
  }, [navigate]);
}

// Small building blocks shared by every page, styled like the iPhone app.

export function Page({ title, back, actions, children, inlineTitle, subtitle }: {
  title?: string; back?: string | boolean; actions?: ReactNode; children: ReactNode; inlineTitle?: boolean; subtitle?: string;
}) {
  const navigate = useSafeNavigate();
  useEffect(() => { document.title = title ? `${title} · Jalopies` : 'Jabroni Jalopies'; }, [title]);
  return (
    <>
      <div className="topbar">
        {back && (
          <button className="back" onClick={() => (typeof back === 'string' ? navigate(back) : navigate(-1))}>
            <Icon name="back" /> Back
          </button>
        )}
        {inlineTitle && title && <span className="title-inline">{title}</span>}
        <span className="spacer" />
        {actions && <div className="actions">{actions}</div>}
      </div>
      {!inlineTitle && title && <h1 className="page-title">{title}</h1>}
      {subtitle && <div className="page-subtitle">{subtitle}</div>}
      {children}
    </>
  );
}

export function Section({ header, footer, children, plain }: { header?: ReactNode; footer?: ReactNode; children?: ReactNode; plain?: boolean }) {
  return (
    <section style={{ marginBottom: 22 }}>
      {header && <div className="section-header">{header}</div>}
      {children && (plain ? <div style={{ margin: '0 16px' }}>{children}</div> : <div className="section" style={{ marginBottom: 0 }}><div className="card">{children}</div></div>)}
      {footer && <div className="section-footer">{footer}</div>}
    </section>
  );
}

export function Row({ to, onClick, icon, children, value, chevron, className = '', disabled }: {
  to?: string; onClick?: () => void; icon?: IconName; children: ReactNode; value?: ReactNode; chevron?: boolean;
  className?: string; disabled?: boolean;
}) {
  const content = (
    <>
      {icon && <span className="icon"><Icon name={icon} size={22} /></span>}
      <span className="grow">{children}</span>
      {value != null && <span className="value">{value}</span>}
      {(chevron ?? !!to) && <Chevron />}
    </>
  );
  if (to) return <Link className={`row link ${className}`} to={to}>{content}</Link>;
  if (onClick) return <button type="button" className={`row link ${className}`} onClick={onClick} disabled={disabled}>{content}</button>;
  return <div className={`row ${className}`}>{content}</div>;
}

export const Chevron = () => <span className="chevron"><Icon name="disclose" size={14} /></span>;

/** An arrow that turns when the row opens or closes a list. */
export const Disclosure = ({ open }: { open: boolean }) => <span className={`chev ${open ? 'open' : ''}`}><Icon name="disclose" size={14} /></span>;

export function Field({ label, children }: { label?: ReactNode; children: ReactNode }) {
  if (label == null) return <div className="field">{children}</div>;
  return <label className="field"><span className="label">{label}</span>{children}</label>;
}

export function ToggleRow({ label, checked, onChange, disabled, detail }: {
  label: ReactNode; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; detail?: ReactNode;
}) {
  return (
    <label className="row" style={{ cursor: disabled ? 'default' : 'pointer' }}>
      <span className="grow">{label}{detail && <div className="caption">{detail}</div>}</span>
      <input type="checkbox" className="toggle" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Badge({ color, children }: { color: 'red' | 'orange' | 'green' | 'gray' | 'blue'; children: ReactNode }) {
  return <span className={`badge ${color}`}>{children}</span>;
}

export function Empty({ icon, title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return <div className="empty">{icon && <div className="big"><Icon name={icon} size={52} /></div>}<h2>{title}</h2>{children}</div>;
}

export const Spinner = () => <div className="spinner" role="status" aria-label="Loading" />;

/** A spinner that explains itself if loading takes more than a few seconds. */
export function LoadingScreen({ waitingFor }: { waitingFor: string[] }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 8000); return () => clearTimeout(t); }, []);
  const online = useOnline();
  return (
    <div style={{ paddingTop: 'calc(40px + env(safe-area-inset-top))' }}>
      <Spinner />
      {slow && (
        <div className="empty" style={{ paddingTop: 0 }}>
          <h2>Still loading…</h2>
          <p>{!online ? "This phone is offline. Sign-in and the first load need a connection." : `Waiting for ${waitingFor.join(', ') || 'Firebase'}.`}</p>
          {loadingProblems.length > 0 && (
            <div className="banner red" style={{ textAlign: 'left', display: 'block', fontSize: 13 }}>
              <b>What went wrong:</b>
              {loadingProblems.map((p, i) => <div key={i} style={{ marginTop: 4, overflowWrap: 'anywhere' }}>{p}</div>)}
            </div>
          )}
          <div style={{ display: 'grid', gap: 10, maxWidth: 320, margin: '16px auto 0' }}>
            <button className="btn" onClick={() => window.location.reload()}>Reload</button>
            <button className="btn plain" style={{ color: 'var(--red)', width: '100%' }} onClick={() => session.signOut()}>Sign Out</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Banner({ color, children, action, icon }: {
  color: 'red' | 'orange' | 'blue' | 'green'; children: ReactNode; action?: ReactNode; icon?: IconName;
}) {
  return <div className={`banner ${color}`}>{icon && <Icon name={icon} size={20} />}<div className="grow">{children}</div>{action}</div>;
}

/** "Marked repaired · Undo" at the bottom of the screen for a few seconds, like the app. */
export function NoticeBar() {
  const { notice } = useObservable(notices);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notices.clear(), notice.undo ? 10_000 : 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  return (
    <div className="notice-area" role="status">
      {notice && (
        <div className="notice">
          <Icon name="checked" size={20} /><span className="grow">{notice.message}</span>
          {notice.undo && <button onClick={() => { notice.undo?.(); notices.clear(); }}>Undo</button>}
        </div>
      )}
    </div>
  );
}

/** A panel over the page with Cancel and one action, like the app's sheets. */
export function Sheet({ title, action, disabled, onAction, onClose, children }: {
  title: string; action: string; disabled?: boolean; onAction: () => void; onClose: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="sheet" aria-label={title} onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="sheet-bar">
        <button className="btn plain" onClick={onClose}>Cancel</button>
        <span className="strong">{title}</span>
        <button className="btn plain strong" disabled={disabled} onClick={onAction}>{action}</button>
      </div>
      {children}
    </dialog>
  );
}

/**
 * Asks before leaving a page with unsaved edits, whichever way it's left (Back, a tab, the
 * browser's own back button, closing it). Call the returned function just before saving.
 */
export function useUnsavedChanges(changed: boolean): () => void {
  const done = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => changed && !done.current
    && currentLocation.pathname !== nextLocation.pathname && !confirmAction(DISCARD_QUESTION));
  useEffect(() => { if (blocker.state === 'blocked') blocker.reset(); }, [blocker]);
  useEffect(() => {
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => { if (!done.current) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);
  return () => { done.current = true; };
}

export const DISCARD_QUESTION = 'Discard your changes? They haven\'t been saved.';

/** Whether a form's values differ from what it opened with. */
export function useChanged(values: unknown): boolean {
  const now = JSON.stringify(values, (_, v) => (v instanceof Uint8Array ? `${v.length}:${v[v.length >> 1]}` : v));
  const [first] = useState(now);
  return now !== first;
}

/** The open fleet, for pages inside the main layout. */
export function useFleet(): FleetStore {
  useObservable(session);
  const fleet = session.fleet;
  if (!fleet) throw new Error('No fleet is open.');
  return useObservable(fleet);
}

/** Shows failed saves and similar problems at the top of the page. */
export function ErrorToast() {
  useObservable(errors);
  useEffect(() => {
    if (!errors.message) return;
    const timer = setTimeout(() => errors.clear(), 9000);
    return () => clearTimeout(timer);
  }, [errors.message]);
  if (!errors.message) return null;
  return (
    <div className="toast">
      <Banner color="red" icon="alert" action={<button className="btn plain" onClick={() => errors.clear()}>OK</button>}>{errors.message}</Banner>
    </div>
  );
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  return online;
}

export function OfflineBanner() {
  const online = useOnline();
  const [sending, setSending] = useState(false);
  useObservable(photoQueue);
  useEffect(() => {
    if (!online) { setSending(false); return; }
    let cancelled = false;
    hasUnsentChanges(3000).then((unsent) => {
      if (cancelled || !unsent) return;
      setSending(true);
      whenSent().then(() => { if (!cancelled) setSending(false); });
    });
    return () => { cancelled = true; };
  }, [online]);
  const photos = photoQueue.pending.length;
  if (!online) {
    return <Banner color="orange" icon="offline">You're offline. Changes are saved on this phone. Open the website again when you have signal to send them.{photos > 0 && ` Photos waiting: ${photos}.`}</Banner>;
  }
  if (sending || photos > 0) {
    return <Banner color="blue" icon="sync">Sending {sending ? 'your saved changes' : `${photos} photo${photos === 1 ? '' : 's'}`}… Keep the website open until this goes away.</Banner>;
  }
  return null;
}

/** Turns a value to an <input type="date"> string and back (local dates). */
export const toDateInput = (d: Date | undefined) => d
  ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
export const fromDateInput = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return y ? new Date(y, m - 1, d, 12) : undefined;
};

export function confirmAction(message: string): boolean {
  return window.confirm(message);
}
