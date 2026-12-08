'use strict';
/**
 * A books file that is not a database at all ("SQLITE_NOTADB: file is not a database") stops the program from starting.
 * Looked for before anything opens the files; with the person's agreement the file is renamed (never deleted), so the
 * program can start and a backup can be restored.
 */
const fs = require('fs');
const path = require('path');

const HEADER = Buffer.from('SQLite format 3\0', 'latin1');

/** true only when the file has content that cannot be a SQLite database (an empty file is a new database) */
function isDamaged(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(HEADER.length);
    const read = fs.readSync(fd, head, 0, head.length, 0);
    return read > 0 && !(read === HEADER.length && head.equals(HEADER));
  } catch (e) {
    return false; // missing or locked: not something to rename
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** the damaged company.db files under the books folder (one folder per company) */
function find(root) {
  let folders = [];
  try { folders = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (e) { return []; }
  return folders.map((d) => path.join(root, d.name, 'company.db')).filter(isDamaged);
}

/** renames each file (and its journal files) to <name>.damaged-<time>; returns the new names */
function setAside(files, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return files.map((file) => {
    const to = `${file}.damaged-${stamp}`;
    fs.renameSync(file, to);
    for (const extra of ['-wal', '-shm', '-journal']) {
      if (fs.existsSync(file + extra)) fs.renameSync(file + extra, to + extra);
    }
    return to;
  });
}

module.exports = { isDamaged, find, setAside };
