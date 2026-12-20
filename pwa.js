// ============================================================
//  pwa.js — Service worker + bouton « Installer l'app »
// ============================================================

(function () {
  // ── Service worker ──
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/service-worker.js', { scope: '/' })
        .catch(err => console.warn('[PWA] Service worker non enregistré :', err));
    });
  }

  const btn = document.getElementById('pwa-install-btn');
  if (!btn) return;

  const isStandalone = () =>
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPad en mode « bureau »

  let deferredPrompt = null;

  function hideButton() { btn.hidden = true; }

  if (isStandalone()) { hideButton(); return; }

  // Android / Chrome / Edge : le navigateur propose l'installation.
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    btn.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    hideButton();
  });

  // iPhone / iPad : pas d'installation automatique, on affiche une aide.
  if (isIOS) btn.hidden = false;

  btn.addEventListener('click', async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      try {
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === 'accepted') hideButton();
      } catch (_) { /* rien */ }
      deferredPrompt = null;
      return;
    }
    if (isIOS) showIOSHelp();
  });

  function showIOSHelp() {
    if (document.getElementById('pwa-ios-overlay')) return;
    const shareIcon =
      '<svg class="pwa-ios-share" viewBox="0 0 16 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M8 1v12M4 5l4-4 4 4"/><path d="M5 8H2v11h12V8h-3"/></svg>';
    const overlay = document.createElement('div');
    overlay.id = 'pwa-ios-overlay';
    overlay.className = 'pwa-ios-overlay';
    overlay.innerHTML = `
      <div class="pwa-ios-sheet" role="dialog" aria-modal="true" aria-labelledby="pwa-ios-title">
        <h3 id="pwa-ios-title">Installer Omniscore sur ton iPhone</h3>
        <ol>
          <li>Touche le bouton <strong>Partager</strong> ${shareIcon} dans la barre de Safari.</li>
          <li>Fais défiler et choisis <strong>Sur l'écran d'accueil</strong>.</li>
          <li>Touche <strong>Ajouter</strong> en haut à droite.</li>
        </ol>
        <p class="pwa-ios-note">L'icône Omniscore apparaîtra sur ton écran d'accueil et s'ouvrira en plein écran.</p>
        <button type="button" class="pwa-ios-close">J'ai compris</button>
      </div>`;
    const close = () => overlay.remove();
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('.pwa-ios-close').addEventListener('click', close);
    document.body.appendChild(overlay);
  }
})();
