import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connectFirebase } from './data/firebase';
import { session } from './data/session';
import { photoQueue } from './data/photos';
import { App } from './App';
import { signal } from './data/signal';
import { setUpOfflineCopy } from './data/offline';
import { Icon } from './ui/icons';
import './ui/app.css';

const root = createRoot(document.getElementById('root')!);

setUpOfflineCopy();
signal.start();

connectFirebase().then(() => {
  session.start();
  photoQueue.load();
  root.render(<StrictMode><App /></StrictMode>);
}).catch((error) => {
  // The settings couldn't be fetched at all, rather than being missing.
  if (!navigator.onLine || error instanceof TypeError) {
    root.render(
      <div className="empty">
        <div className="big"><Icon name="offline" size={52} /></div>
        <h2>No signal</h2>
        <p>The website isn't saved on this phone yet. Open it once with signal, and after that it opens without it.</p>
        <button className="btn" style={{ maxWidth: 320 }} onClick={() => window.location.reload()}>Try Again</button>
      </div>,
    );
    return;
  }
  root.render(
    <div className="empty">
      <div className="big"><Icon name="settings" size={52} /></div>
      <h2>Website not connected yet</h2>
      <p>This copy of Jabroni Jalopies isn't connected to Firebase. See WEB_SETUP.md in the project repository.</p>
    </div>,
  );
});
