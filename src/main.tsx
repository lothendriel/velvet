import { createRoot } from 'react-dom/client';

// Import polyfills first
import './lib/polyfills.ts';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import App from './App.tsx';
import './index.css';

// FIXME: a custom font should be used. Eg:
// import '@fontsource-variable/<font-name>';

// Discourage saving media: block the right-click menu site-wide and prevent
// images/videos from being dragged out of the page. Text fields keep their
// context menu so users can still paste and edit normally.
const EDITABLE_SELECTOR = 'input, textarea, [contenteditable="true"], [contenteditable=""]';

document.addEventListener('contextmenu', (event) => {
  const target = event.target;
  if (target instanceof Element && target.closest(EDITABLE_SELECTOR)) return;
  event.preventDefault();
});

document.addEventListener('dragstart', (event) => {
  const target = event.target;
  if (target instanceof Element && target.closest('img, video, audio, canvas, picture')) {
    event.preventDefault();
  }
});

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
