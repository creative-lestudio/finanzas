import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initNativeShell, isNative, listenWidgetLinks } from './lib/native';
import { StoreProvider } from './store';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StoreProvider>
    <App />
  </StoreProvider>,
);

// Service worker solo en la web publicada (no en desarrollo ni dentro de un iframe de vista previa).
void initNativeShell();
void listenWidgetLinks();

if (!isNative() && 'serviceWorker' in navigator && import.meta.env.PROD && window.self === window.top && location.protocol === 'https:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js').catch(() => {});
  // Si se instala una versión nueva mientras la app está abierta, se avisa (sin recargar a la fuerza).
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) window.dispatchEvent(new Event('finanzas:update'));
  });
}
