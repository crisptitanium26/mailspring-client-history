'use strict';

function selectMessages(ids, selected, anchor, clicked, range, toggle) {
  const start = ids.indexOf(anchor);
  const end = ids.indexOf(clicked);
  if (range && start !== -1 && end !== -1) {
    return ids.slice(Math.min(start, end), Math.max(start, end) + 1);
  }
  if (toggle) {
    return selected.includes(clicked) ? selected.filter(id => id !== clicked) : [...selected, clicked];
  }
  return [clicked];
}

function planMoves(messages, destination, getFolder, isOutgoing) {
  const groups = new Map();
  let skipped = 0;
  for (const message of messages) {
    if (message.accountId !== destination.accountId || message.draft ||
        Object.hasOwn(message.folders || {}, destination.id)) {
      skipped++;
      continue;
    }
    const sources = Object.entries(message.folders || {})
      .filter(([, flags]) => !(flags & 4))
      .map(([id]) => getFolder(id))
      .filter(folder => folder && !['drafts', 'trash', 'spam', 'all'].includes(folder.role));
    const preferred = isOutgoing(message) ? 'sent' : 'inbox';
    const source = sources.find(folder => folder.role === preferred) ||
      (sources.length === 1 ? sources[0] : null);
    if (!source) {
      skipped++;
      continue;
    }
    if (!groups.has(source.id)) groups.set(source.id, []);
    groups.get(source.id).push(message);
  }
  return { groups, skipped };
}

module.exports = { selectMessages, planMoves };
