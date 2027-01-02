import { useSyncExternalStore } from 'react';

// Computers get a side menu and the truck list beside the open truck. Phones and tablets keep the app's screens.
// The same width is used in app.css ("Computer layout").
const wide = window.matchMedia('(min-width: 1024px)');

const subscribe = (changed: () => void) => {
  wide.addEventListener('change', changed);
  return () => wide.removeEventListener('change', changed);
};

export const useWide = () => useSyncExternalStore(subscribe, () => wide.matches);

/** "phone", or "computer" where there's a mouse, for messages such as "saved on this phone". */
export const deviceName = () => (window.matchMedia('(hover: hover) and (pointer: fine)').matches ? 'computer' : 'phone');
