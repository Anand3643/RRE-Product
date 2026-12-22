/* Top quick-action toolbar: the More Actions menu (open/close, Esc, arrow keys, click outside). The buttons themselves call the same functions the old right-hand column did. */
(function () {
  'use strict';
  const menu = () => document.getElementById('qt-more-menu'), btn = () => document.getElementById('qt-more-btn');
  const isOpen = () => { const m = menu(); return !!m && !m.classList.contains('hidden'); };
  window.qtMoreOpen = isOpen;
  window.qtCloseMore = function (focusBack) {
    const m = menu(), b = btn(); if (!m) return;
    m.classList.add('hidden'); if (b) { b.setAttribute('aria-expanded', 'false'); if (focusBack) b.focus(); }
  };
  window.qtToggleMore = function () {
    const m = menu(), b = btn(); if (!m) return;
    if (isOpen()) return window.qtCloseMore();
    m.classList.remove('hidden'); b.setAttribute('aria-expanded', 'true');
  };
  // Esc closes the menu first (it must not also jump to the Gateway); arrows move between items
  window.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); window.qtCloseMore(true); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...menu().querySelectorAll('.qt-item')], i = items.indexOf(document.activeElement);
      e.preventDefault(); e.stopImmediatePropagation();
      (items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length] || items[0]).focus();
    }
  }, true);
  document.addEventListener('mousedown', (e) => { if (isOpen() && !e.target.closest('.qt-more')) window.qtCloseMore(); });
  window.addEventListener('blur', () => { if (isOpen()) window.qtCloseMore(); });
})();
