/* ==========================================================================
   i18n.js — tiny translation helper. Locales are embedded so the app stays
   offline. Add keys to LOCALES below; missing keys fall back to English.
   ========================================================================== */
const I18n = (() => {
  const LOCALES = {
    en: {
      'app.ready': 'PocketOffice ready — Alt+1..6 to switch apps, Ctrl+K for commands',
      'backup.title': 'Backup & storage',
      'common.close': 'Close',
    },
    es: {
      'app.ready': 'PocketOffice listo — Alt+1..6 para cambiar de herramienta, Ctrl+K para comandos',
      'backup.title': 'Copia de seguridad y almacenamiento',
      'common.close': 'Cerrar',
    },
  };
  let lang = 'en';
  try { lang = localStorage.getItem('po:lang') || (navigator.language || 'en').slice(0, 2); } catch (e) { /* ignore */ }
  if (!LOCALES[lang]) lang = 'en';

  function t(key, params) {
    const str = (LOCALES[lang] && LOCALES[lang][key]) || (LOCALES.en && LOCALES.en[key]) || key;
    if (!params) return str;
    return str.replace(/\{(\w+)\}/g, (_, k) => (params[k] == null ? '' : params[k]));
  }
  function setLang(l) { if (LOCALES[l]) { try { localStorage.setItem('po:lang', l); } catch (e) {} location.reload(); } }
  function getLang() { return lang; }
  function available() { return Object.keys(LOCALES); }
  return { t, setLang, getLang, available, LOCALES };
})();
