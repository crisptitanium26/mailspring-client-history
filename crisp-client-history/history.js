'use strict';

const PAGE_SIZE = 50;
const CONTACT_MATCH = ['from', 'to', 'cc', 'bcc'].map(field =>
  `EXISTS (SELECT 1 FROM json_each(m.data, '$.${field}') AS p
           WHERE lower(json_extract(p.value, '$.email')) = ?)`
).join(' OR ');

const HISTORY_SQL = `SELECT m.id, m.date, m.data
  FROM Message AS m
  WHERE m.accountId = ? AND m.draft = 0 AND (${CONTACT_MATCH})
  ORDER BY m.date DESC, m.id DESC
  LIMIT ? OFFSET ?`;

function email(address) {
  return String(address || '').trim().toLowerCase();
}

function files(message) {
  return (message.files || []).map(file => file.filename || 'Unnamed attachment');
}

function folderStatus(message, folder, categoryForId) {
  if (!message.folders || !Object.keys(message.folders).length) return 'Folder unknown';
  if (!folder) return Object.keys(message.folders).map(categoryForId).filter(Boolean).join(', ') || 'Folder unknown';
  if (Object.hasOwn(message.folders, folder.id)) return 'Filed here';
  const names = Object.keys(message.folders).map(categoryForId).filter(Boolean);
  return names.length ? `Elsewhere · ${names.join(', ')}` : 'Elsewhere';
}

module.exports = { HISTORY_SQL, PAGE_SIZE, email, files, folderStatus };
