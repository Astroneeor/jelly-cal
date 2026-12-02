import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './design/fonts.css';
import './design/tokens.css';
import './design/base.css';
import './design/jelly.css';
import './pages/pages.css';
import './app/app.css';
import { applyTheme, storedTheme } from './design/theme';
import { Root } from './app/Root';

// First paint uses the remembered theme (the server's prefs replace it once loaded).
applyTheme(storedTheme());

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root mount element');
createRoot(root).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
