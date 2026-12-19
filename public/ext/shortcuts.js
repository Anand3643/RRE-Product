/**
 * RRE Tally — the one list of keyboard shortcuts: which key does what, and on which screen.
 * The keys are handled where each screen lives; this list is what they must agree with. A key is added here first:
 * conflicts() names any key claimed twice on the same screen, and test_shortcuts_browser.js presses every entry.
 * A screen's own key comes before the general one ('anywhere') while that screen is open.
 */
(function () {
  'use strict';
  const LIST = [];
  const add = (scope, rows) => rows.forEach(([keys, does]) => LIST.push({ scope, keys, does }));

  add('anywhere', [
    ['F1', 'Help'], ['Shift+F1', 'Help & Support'], ['F2', 'Change date'], ['Alt+F2', 'Change period'], ['F3', 'Company'],
    ['F4', 'Contra voucher'], ['F5', 'Payment voucher'], ['F6', 'Receipt voucher'], ['F7', 'Journal voucher'], ['F8', 'Sales voucher'], ['F9', 'Purchase voucher'], ['F10', 'Other vouchers'],
    ['F11', 'Features'], ['F12', 'Configure'], ['Alt+F5', 'Debit Note'], ['Alt+F6', 'Credit Note'], ['Alt+F7', 'Stock Journal'],
    ['Ctrl+K', 'Search everything'], ['Ctrl+N', 'Calculator'], ['Alt+A', 'Ask AI'], ['Alt+W', 'AI Workspace'], ['Alt+G', 'Go To'], ['Alt+D', 'Dashboard'],
    ['Alt+C', 'Create ledger'], ['Alt+K', 'Company menu'], ['Alt+O', 'Import menu'], ['Alt+E', 'Export menu'], ['Alt+M', 'Share menu'], ['Alt+P', 'Print menu (on a voucher or report: print it)'], ['Alt+T', 'Themes'], ['Alt+Y', 'Data menu'], ['Alt+Z', 'Exchange menu'], ['Shift+Alt+V', 'Voice assistant']
  ]);
  add('gateway', [
    ['W', 'AI Workspace'], ['O', 'AI Copilot'], ['I', 'Import documents'], ['C', 'Create master'], ['A', 'Alter master'], ['H', 'Chart of Accounts'], ['V', 'Vouchers'], ['K', 'Day Book'],
    ['N', 'Banking'], ['B', 'Balance Sheet'], ['P', 'Profit & Loss'], ['S', 'Stock Summary'], ['R', 'Ratio Analysis'], ['D', 'Display more reports']
  ]);
  add('display-more', [
    ['T', 'Trial Balance'], ['D', 'Day Book'], ['C', 'Cash/Bank books'], ['A', 'Account books'], ['S', 'Outstandings'], ['I', 'Stock Summary'], ['O', 'GST'], ['R', 'Ratio Analysis'], ['B', 'Bank reconciliation'], ['Q', 'Back to Gateway']
  ]);
  add('voucher', [['Alt+C', 'Create or alter the ledger of the field'], ['Ctrl+A', 'Accept the voucher'], ['Alt+S', 'Save the voucher']]);
  add('daybook', [
    ['E', 'Export'], ['M', 'Share'], ['P', 'Print'], ['F1', 'Help'], ['F2', 'Date'], ['F3', 'Company'], ['F4', 'Voucher type'], ['F7', 'Show profit'], ['F8', 'Columnar'],
    ['B', 'Basis of values'], ['H', 'Change view'], ['J', 'Exception reports'], ['L', 'Save view'], ['F', 'Apply filter'], ['Alt+F', 'Filter details'], ['Alt+X', 'Cancel voucher'], ['R', 'Remove line'], ['U', 'Restore line']
  ]);

  /** Keys claimed more than once on the same screen. */
  function conflicts(list) {
    const seen = new Map(), bad = [];
    for (const s of list || LIST) {
      const id = `${s.scope} ${s.keys.toLowerCase()}`;
      if (seen.has(id)) bad.push(`${s.scope}: ${s.keys} is both "${seen.get(id)}" and "${s.does}"`); else seen.set(id, s.does);
    }
    return bad;
  }
  window.RREShortcuts = { list: LIST.map((s) => ({ ...s })), conflicts };
  const clash = conflicts();
  if (clash.length) console.error('[Shortcuts] ' + clash.join('; '));
})();
