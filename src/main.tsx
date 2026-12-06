import '@fontsource-variable/lexend';
import '@fontsource/noto-music';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { boot } from './ui/boot';
import App from './ui/App';
import './ui/styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
void boot();
