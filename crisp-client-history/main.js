'use strict';

const {
  AccountStore, Actions, CategoryStore, ChangeFolderTask, ComponentRegistry, DatabaseStore,
  ExtensionRegistry, FocusedContentStore, Folder,
  FocusedPerspectiveStore, MailboxPerspective, Message, MessageStore, MessageViewExtension, React, Thread, WorkspaceStore,
} = require('mailspring-exports');
const { HISTORY_SQL, FOLDER_MESSAGES_SQL, PAGE_SIZE, email, files, folderStatus } = require('./history');

const { selectMessages, planMoves } = require('./filing');
const h = React.createElement;
const DRAG_TYPE = 'application/x-crisp-client-history';
const readingListeners = new Set();
let lastRenderedMessage;
const renderedRows = new Map();
let readingScrollRequest;
let locatedReference;
let folderMessagesMode = true;
const folderReferenceListeners = new Set();

function publishFolderReference() {
  for (const listener of folderReferenceListeners) listener();
}

async function focusFolderEmail(row, folder, isCurrent) {
  const thread = await DatabaseStore.find(Thread, row.threadId);
  if (!isCurrent()) return 'cancelled';
  if (!thread) return 'missing';
  const filed = Object.hasOwn(row.folders || {}, folder.id);
  if (!filed && (folderMessagesMode || !thread.categories?.some(category => category.id === folder.id))) {
    return 'outside';
  }
  locatedReference = { row, folderId: folder.id, shown: false };
  Actions.setFocus({ collection: 'thread', item: thread });
  publishFolderReference();
  return filed ? 'filed' : 'thread';
}
const time = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short',
});

function readableBody(message) {
  if (message.plaintext) return message.body || '';
  // Template contents are inert. Only text is rendered, including for external mail.
  const template = document.createElement('template');
  template.innerHTML = message.body || '';
  template.content.querySelectorAll('script,style,svg,iframe,object').forEach(node => node.remove());
  template.content.querySelectorAll('br,p,div,li,blockquote,tr').forEach(node => node.after('\n'));
  return template.content.textContent.trim();
}

class ClientHistory extends React.Component {
  static displayName = 'CrispClientHistory';

  state = { rows: [], more: false, loading: true, error: false, attachments: false, preview: null, selected: [], notice: '', readingId: null };
  request = 0;
  previewRequest = 0;

  componentDidMount() {
    this.stopFolder = FocusedPerspectiveStore.listen(() => this.forceUpdate());
    this.stopFocus = FocusedContentStore.listen(() => {
      if (this.account() !== this.accountId) this.reset();
      this.updateReadingMessage();
    });
    folderReferenceListeners.add(this.onFolderReference);
    this.stopReading = MessageStore.listen(() => {
      this.updateReadingMessage();
      this.revealLocatedMessage();
    });
    readingListeners.add(this.onMessageRendered);
    this.stopDatabase = DatabaseStore.listen(change => {
      if (change.objectClass !== Message.name && change.objectClass !== Message) return;
      const address = email(this.props.contact.email);
      const relevant = change.objects.some(message =>
        message.accountId === this.accountId &&
        [...(message.from || []), ...(message.to || []), ...(message.cc || []), ...(message.bcc || [])]
          .some(person => email(person.email) === address)
      );
      if (!relevant) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.load(0, Math.max(PAGE_SIZE, this.state.rows.length)), 500);
    });
    document.addEventListener('dragover', this.onDragOver, true);
    document.addEventListener('drop', this.onDrop, true);
    this.reset();
    this.updateReadingMessage();
    this.revealLocatedMessage();
  }

  componentDidUpdate(previousProps, previousState) {
    if (previousProps.contact.email !== this.props.contact.email) this.reset();
    if (previousState.readingId !== this.state.readingId ||
        (previousState.rows !== this.state.rows &&
          !previousState.rows.some(row => row.id === this.state.readingId)) ||
        previousState.attachments !== this.state.attachments) {
      this.revealReadingRow();
    }
  }

  componentWillUnmount() {
    this.unmounted = true;
    clearTimeout(this.locateTimer);
    clearTimeout(this.hoverTimer);
    clearTimeout(this.closeTimer);
    document.removeEventListener('dragover', this.onDragOver, true);
    document.removeEventListener('drop', this.onDrop, true);
    this.endDrag();
    this.request++;
    this.previewRequest++;
    clearTimeout(this.timer);
    this.stopFolder();
    this.stopFocus();
    this.stopReading();
    folderReferenceListeners.delete(this.onFolderReference);
    readingListeners.delete(this.onMessageRendered);
    this.stopDatabase();
  }

  onMessageRendered = message => {
    const thread = FocusedContentStore.focused('thread');
    if (!thread || message.threadId !== thread.id || message.draft) return;
    const expanded = MessageStore.itemsExpandedState();
    const currentIsExpanded = MessageStore.threadId() === thread.id && expanded[this.readingId];
    if (!currentIsExpanded || message.id === this.readingId) this.setReadingId(message.id);
  };

  setReadingId(id) {
    if (this.readingId === id) return;
    this.readingId = id;
    this.setState({ readingId: id });
  }

  updateReadingMessage = () => {
    const thread = FocusedContentStore.focused('thread');
    const items = thread?.id === MessageStore.threadId() && !MessageStore.itemsLoading()
      ? MessageStore.items().filter(item => !item.draft)
      : [];
    const expanded = MessageStore.itemsExpandedState();
    const requested = locatedReference?.row;
    if (locatedReference?.shown && thread?.id !== requested.threadId) locatedReference = null;
    const previous = this.expandedMessages || {};
    const opened = items.findLast(item => expanded[item.id] === 'explicit' && previous[item.id] !== 'explicit');
    const current = items.find(item => item.id === this.readingId && expanded[item.id]);
    const latest = items.findLast(item => expanded[item.id]);
    this.expandedMessages = items.length ? expanded : {};
    const rendered = thread && lastRenderedMessage?.threadId === thread.id
      ? lastRenderedMessage : null;
    if (locatedReference && thread?.id === requested.threadId && items.some(item => item.id === requested.id)) {
      if (!locatedReference.shown || !opened || opened.id === requested.id) {
        this.setReadingId(requested.id);
        return;
      }
      locatedReference = null;
    }
    this.setReadingId((opened || current || latest || rendered || items.at(-1))?.id || null);
  };

  revealReadingRow() {
    const list = this.historyList;
    const row = list?.querySelector('.ch-row.ch-reading');
    if (!row) return;
    const bounds = list.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }

  account() {
    return FocusedContentStore.focused('thread')?.accountId;
  }

  reset() {
    clearTimeout(this.locateTimer);
    clearTimeout(this.timer);
    this.closePreview();
    this.accountId = this.account();
    this.anchor = null;
    this.endDrag();
    this.setState({ rows: [], more: false, preview: null, selected: [], notice: '' });
    this.load();
  }

  async load(offset = 0, count = PAGE_SIZE) {
    const request = ++this.request;
    this.setState({ loading: true, error: false });
    try {
      const address = email(this.props.contact.email);
      const result = this.accountId && address
        ? await DatabaseStore._query(HISTORY_SQL, [
          this.accountId, address, address, address, address, count + 1, offset,
        ], true)
        : [];
      if (request !== this.request) return;
      const rows = result.slice(0, count).map(row => ({
        ...JSON.parse(row.data), id: row.id, timestamp: row.date,
      }));
      this.setState(state => ({
        rows: offset
          ? [...new Map([...state.rows, ...rows].map(row => [row.id, row])).values()]
          : rows,
        more: result.length > count,
        loading: false,
      }));
    } catch (error) {
      if (request === this.request) this.setState({ loading: false, error: true });
    }
  }

  openHover(row) {
    clearTimeout(this.closeTimer);
    clearTimeout(this.hoverTimer);
    if (this.draggedIds || this.state.preview?.row.id === row.id) return;
    this.hoverTimer = setTimeout(() => this.preview(row), 300);
  }

  leaveHover = () => {
    clearTimeout(this.hoverTimer);
    clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(this.closePreview, 350);
  };

  closePreview = () => {
    clearTimeout(this.hoverTimer);
    clearTimeout(this.closeTimer);
    this.previewRequest++;
    if (this.state.preview) this.setState({ preview: null });
  };

  async locateInFolder(row) {
    this.closePreview();
    const request = this.locateRequest = (this.locateRequest || 0) + 1;
    locatedReference = null;
    readingScrollRequest = null;
    const folder = this.currentFolder();
    if (!folder || !row.threadId) {
      this.setState({ notice: 'This email is outside the open folder. Drag it into the folder to file it.' });
      return;
    }
    try {
      const outcome = await focusFolderEmail(row, folder, () =>
        !this.unmounted && request === this.locateRequest && this.currentFolder()?.id === folder.id
      );
      if (this.unmounted || request !== this.locateRequest || outcome === 'cancelled') return;
      const notices = {
        outside: 'Outside this folder. Drag this email into the folder to file it.',
        missing: 'Mailspring could not find this email.',
        thread: 'Thread opened. This individual email is filed elsewhere.',
      };
      this.setState({ notice: notices[outcome] || '' });
      this.revealLocatedMessage();
    } catch (error) {
      if (!this.unmounted && request === this.locateRequest) {
        this.setState({ notice: 'Mailspring could not open this email in the folder list.' });
      }
    }
  }

  onFolderReference = () => {
    this.updateReadingMessage();
    this.revealLocatedMessage();
  };

  revealLocatedMessage() {
    const target = locatedReference;
    if (!target || target.shown || this.currentFolder()?.id !== target.folderId) return;
    const { row } = target;
    if (MessageStore.itemsLoading() || MessageStore.threadId() !== row.threadId) return;
    if (!MessageStore.items().some(message => message.id === row.id)) {
      if (MessageStore.itemIds().includes(row.id)) Actions.toggleHiddenMessages();
      return;
    }
    target.shown = true;
    this.expandedMessages = { ...MessageStore.itemsExpandedState() };
    this.setReadingId(row.id);
    const element = renderedRows.get(row.id);
    if (element?.isConnected) {
      requestAnimationFrame(() => element.scrollIntoView({ block: 'nearest' }));
    } else {
      readingScrollRequest = row.id;
    }
    if (!MessageStore.itemsExpandedState()[row.id]) Actions.toggleMessageIdExpanded(row.id);
  }

  async preview(row) {
    const request = ++this.previewRequest;
    this.setState({ preview: { row, text: 'Loading message…' } });
    try {
      const message = await DatabaseStore.find(Message, row.id).include(Message.attributes.body).background();
      if (request !== this.previewRequest) return;
      this.setState({ preview: {
        row,
        text: message?.body ? readableBody(message) : row.snippet || 'Message body is not cached yet.',
      } });
    } catch (error) {
      if (request === this.previewRequest) {
        this.setState({ preview: { row, text: 'The locally cached message could not be opened.' } });
      }
    }
  }

  currentFolder() {
    const categories = FocusedPerspectiveStore.current().categories();
    return categories.length === 1 && categories[0].accountId === this.accountId ? categories[0] : null;
  }

  isOutgoing(row) {
    const sender = row.from?.[0];
    const account = AccountStore.accountForId(this.accountId);
    if (!account || !sender?.email) return false;
    return [
      account.emailAddress,
      ...account.aliases.map(alias => account.meUsingAlias(alias).email),
    ].map(email).includes(email(sender.email));
  }

  chooseRow(event, row, visible) {
    const toggle = event.ctrlKey || event.metaKey;
    this.setState(state => ({
      selected: selectMessages(visible.map(item => item.id), state.selected, this.anchor,
        row.id, event.shiftKey, toggle),
      notice: '',
    }));
    if (!event.shiftKey || !this.anchor) this.anchor = row.id;

  }

  clickHistoryRow(event, row, visible) {
    clearTimeout(this.locateTimer);
    if (event.detail > 1) return;
    this.chooseRow(event, row, visible);
    if (event.shiftKey || event.ctrlKey || event.metaKey) return;

    const folderId = this.currentFolder()?.id;
    this.locateTimer = setTimeout(() => {
      if (this.currentFolder()?.id === folderId) this.locateInFolder(row);
    }, 250);
  }

  openMessage(event, row) {
    clearTimeout(this.locateTimer);
    if (event.shiftKey || event.ctrlKey || event.metaKey || !row.threadId) return;
    this.closePreview();
    AppEnv.newWindow({
      title: false,
      hidden: false,
      windowKey: `client-history-message-${row.id}`,
      windowType: 'thread-popout',
      windowProps: {
        threadId: row.threadId,
        perspectiveJSON: FocusedPerspectiveStore.current().toJSON(),
        clientHistoryMessageId: row.id,
      },
    });
  }

  startDrag(event, row, visible) {
    clearTimeout(this.locateTimer);
    this.closePreview();
    if (this.filing) {
      event.preventDefault();
      return;
    }
    const selected = this.state.selected.includes(row.id)
      ? visible.filter(item => this.state.selected.includes(item.id)).map(item => item.id)
      : [row.id];
    this.draggedIds = selected;
    this.setState({ selected, notice: '' });
    event.dataTransfer.setData(DRAG_TYPE, 'selected');
    event.dataTransfer.effectAllowed = 'move';
  }

  endDrag = () => {
    this.draggedIds = null;
    this.dropColumn?.classList.remove('crisp-history-drop-target');
    this.dropColumn = null;
  };

  onDragOver = event => {
    if (!this.draggedIds || !event.dataTransfer?.types.includes(DRAG_TYPE)) return;
    const column = event.target.closest?.('.column-ThreadList');
    const folder = this.currentFolder();
    const active = column && folder instanceof Folder && folder.isUserCategory();
    if (this.dropColumn && (!active || this.dropColumn !== column)) {
      this.dropColumn.classList.remove('crisp-history-drop-target');
      this.dropColumn = null;
    }
    if (!active) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    this.dropColumn = column;
    column.classList.add('crisp-history-drop-target');
  };

  onDrop = async event => {
    if (!this.draggedIds || !event.dataTransfer?.types.includes(DRAG_TYPE)) return;
    if (!event.target.closest?.('.column-ThreadList')) return;
    const folder = this.currentFolder();
    if (!(folder instanceof Folder) || !folder.isUserCategory()) return;
    event.preventDefault();
    event.stopPropagation();

    const ids = this.draggedIds;
    this.endDrag();
    this.filing = true;
    const accountId = this.accountId;
    this.setState({ notice: 'Checking selected messages…' });
    try {
      const messages = await DatabaseStore.modelify(Message, ids);
      if (accountId !== this.accountId || this.currentFolder()?.id !== folder.id || this.unmounted) return;
      const { groups, skipped } = planMoves(messages, folder, id => {
        const category = CategoryStore.byId(accountId, id);
        return category instanceof Folder ? category : null;
      }, message => this.isOutgoing(message));
      let queued = 0;
      for (const [sourceId, items] of groups) {
        Actions.queueTask(new ChangeFolderTask({ folder, messages: items, sourceFolderIds: [sourceId] }));
        queued += items.length;
      }
      const notMoved = ids.length - messages.length + skipped;
      const suffix = notMoved ? ` ${notMoved} already filed or without a clear source folder.` : '';
      this.setState({
        selected: [],
        notice: queued ? `Move queued for ${queued} to ${folder.displayName}.${suffix}`
          : `No move queued.${suffix}`,
      });
    } catch (error) {
      if (!this.unmounted) this.setState({ notice: 'Could not queue all selected messages. Check folder placement before retrying.' });
    } finally {
      this.filing = false;
    }
  };

  renderRow(row, folder, visible) {
    const contact = this.props.contact;
    const name = contact.name || contact.email;
    const incoming = (row.from || []).some(person => email(person.email) === email(contact.email));
    const sender = row.from?.[0];
    const outgoing = this.isOutgoing(row);
    const senderName = sender?.name || sender?.email || 'Unknown sender';
    const direction = outgoing ? `You → ${name}` : incoming ? `From ${name}` : `${senderName} → ${name}`;
    const status = folderStatus(row, folder, id => CategoryStore.byId(this.accountId, id)?.displayName);
    const names = files(row);
    const reading = row.id === this.state.readingId;
    const rowClass = ['ch-row', outgoing && 'ch-outgoing', reading && 'ch-reading'].filter(Boolean).join(' ');
    return h('li', { key: row.id },
      h('button', {
        type: 'button',
        className: rowClass,
        'aria-pressed': this.state.selected.includes(row.id),
        'aria-current': reading ? 'true' : undefined,
        draggable: true,
        onClick: event => this.clickHistoryRow(event, row, visible),
        onMouseEnter: () => this.openHover(row),
        onMouseLeave: this.leaveHover,
        onDoubleClick: event => this.openMessage(event, row),
        onDragStart: event => this.startDrag(event, row, visible),
        onDragEnd: this.endDrag,
      },
        h('span', { className: 'ch-row-meta' },
          h('strong', { title: direction }, direction),
          h('time', null, row.timestamp == null ? 'Date unknown' : time.format(new Date(row.timestamp * 1000)))
        ),
        h('span', { className: 'ch-subject', title: status },
          reading && h('span', { className: 'ch-reading-label' }, 'Reading'),
          row.subject || '(No subject)'
        ),
        folder?.isUserCategory?.() && !Object.hasOwn(row.folders || {}, folder.id) &&
          h('small', { className: 'ch-outside' }, row.folders ? 'Outside this folder' : 'Folder unknown'),
        this.state.attachments && h('span', { className: 'ch-files' }, names.join(' · '))
      )
    );
  }

  render() {
    const { rows, more, loading, error, attachments, preview } = this.state;
    const folder = this.currentFolder();
    const visible = attachments ? rows.filter(row => files(row).length) : rows;
    return h('section', { className: 'crisp-history', 'aria-label': 'Client history' },
      h('h3', null, 'Client history'),
      h('div', { className: 'ch-tools' },
        h('button', { type: 'button', 'aria-pressed': !attachments, onClick: () => this.setState({ attachments: false }) }, 'History'),
        h('button', { type: 'button', 'aria-pressed': attachments, onClick: () => this.setState({ attachments: true }) }, 'Attachments'),
        h('button', { type: 'button', disabled: loading, onClick: () => this.load() }, 'Refresh')
      ),
      preview && h('div', {
        className: 'ch-preview',
        onMouseEnter: () => clearTimeout(this.closeTimer),
        onMouseLeave: this.leaveHover,
      },
        h('button', { type: 'button', onClick: this.closePreview }, 'Close preview'),
        h('strong', null, preview.row.subject || '(No subject)'),
        attachments && h('span', null, files(preview.row).join(' · ')),
        h('div', { className: 'ch-preview-text' }, preview.text)
      ),
      error && h('p', { role: 'alert' }, 'Could not load client history. Use Refresh to try again.'),
      loading && h('p', { role: 'status' }, 'Loading history…'),
      !loading && !error && !visible.length && h('p', null,
        attachments && more ? 'No attachments in these messages. Load older messages to check further.' :
          attachments ? 'No attachments in the synced history.' : 'No synced messages for this contact.'),
      this.state.notice && h('p', { role: 'status' }, this.state.notice),
      h('ol', { ref: element => { this.historyList = element; } }, visible.map(row => this.renderRow(row, folder, visible))),
      more && h('button', { type: 'button', disabled: loading, onClick: () => this.load(rows.length) }, 'Load older messages')
    );
  }
}

class ClientFolderMessages extends React.Component {
  static displayName = 'CrispClientFolderMessages';

  state = { folder: null, rows: [], loading: false, error: false, limit: 150, messages: folderMessagesMode };
  request = 0;

  componentDidMount() {
    this.stopPerspective = FocusedPerspectiveStore.listen(this.updateFolder);
    this.stopFocus = FocusedContentStore.listen(this.refreshReference);
    this.stopReading = MessageStore.listen(this.refreshReference);
    folderReferenceListeners.add(this.refreshReference);
    this.stopDatabase = DatabaseStore.listen(change => {
      if (change.objectClass !== Message.name || !this.folder || !this.state.messages) return;
      if (!change.objects.some(message => message.accountId === this.folder.accountId)) return;
      clearTimeout(this.reloadTimer);
      this.reloadTimer = setTimeout(() => this.load(this.state.limit), 350);
    });
    this.updateFolder();
  }

  componentWillUnmount() {
    this.unmounted = true;
    this.request++;
    clearTimeout(this.reloadTimer);
    this.stopPerspective();
    this.stopFocus();
    this.stopReading();
    this.stopDatabase();
    folderReferenceListeners.delete(this.refreshReference);
  }

  updateFolder = () => {
    const categories = FocusedPerspectiveStore.current().categories();
    const category = categories.length === 1 ? categories[0] : null;
    const folder = category instanceof Folder && category.isUserCategory() ? category : null;
    if (this.folder?.id === folder?.id) return;
    this.folder = folder;
    this.request++;
    // Open the newest filed email on folder entry.
    this.openNewestOnLoad = Boolean(folder);
    this.setState({ folder, rows: [], limit: 150, more: false, loading: false, error: false, notice: '', referenceId: null });
    if (folder && folderMessagesMode) this.load(150);
  };

  async load(limit) {
    const folder = this.folder;
    if (!folder) return;
    const request = ++this.request;
    this.setState({ loading: true, error: false, limit });
    try {
      const result = await DatabaseStore._query(FOLDER_MESSAGES_SQL, [folder.accountId, folder.id, limit + 1], true);
      if (this.request !== request) return;
      const rows = result.slice(0, limit).map(row => ({
        ...JSON.parse(row.data), id: row.id, timestamp: row.date,
      }));
      this.setState({ rows, more: result.length > limit, loading: false }, () => {
        if (this.openNewestOnLoad && this.state.messages && rows.length) {
          this.openNewestOnLoad = false;
          if (!FocusedContentStore.focused('thread')) {
            this.select(rows[0]);
            return;
          }
        }
        this.revealFolderRow();
      });
    } catch (error) {
      if (this.request === request) this.setState({ loading: false, error: true });
    }
  }

  activeId() {
    const thread = FocusedContentStore.focused('thread');
    if (!thread) return null;
    const target = locatedReference;
    if (target?.folderId === this.folder?.id && target?.row.threadId === thread.id) return target.row.id;
    if (thread.id !== MessageStore.threadId() || MessageStore.itemsLoading()) return null;
    const expanded = MessageStore.itemsExpandedState();
    const items = MessageStore.items().filter(item => !item.draft);
    return (items.findLast(item => expanded[item.id] === 'explicit') ||
      items.findLast(item => expanded[item.id]) || items.at(-1))?.id || null;
  }

  refreshReference = () => {
    if (!this.state.messages) return;
    const id = this.activeId();
    if (id !== this.state.referenceId) this.setState({ referenceId: id }, this.revealFolderRow);
  };

  revealFolderRow = () => {
    const row = this.list?.querySelector('[aria-current="true"]');
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      return;
    }
    const target = locatedReference;
    if (this.state.messages && this.state.more && !this.state.loading && !this.state.error &&
        target?.folderId === this.folder?.id && target?.row.id === this.state.referenceId &&
        !this.state.rows.some(message => message.id === target.row.id)) {
      this.load(this.state.limit + 150);
    }
  };

  async select(row) {
    const folder = this.folder;
    if (!folder) return;
    this.openNewestOnLoad = false;
    const selection = this.selection = (this.selection || 0) + 1;
    try {
      const outcome = await focusFolderEmail(row, folder, () =>
        !this.unmounted && this.selection === selection && this.folder?.id === folder.id
      );
      if (this.folder?.id === folder.id) {
        this.setState({ notice: outcome === 'filed' ? '' : 'This message could not be opened.' });
      }
    } catch (error) {
      if (this.folder?.id === folder.id) this.setState({ notice: 'This message could not be opened.' });
    }
  }

  setMode(messages) {
    if (this.state.messages === messages) return;
    folderMessagesMode = messages;
    this.setState({ messages });
    if (messages) {
      this.load(this.state.limit);
      this.setState({ referenceId: this.activeId() });
    }
  }

  render() {
    const { folder, rows, loading, error, more, messages, referenceId, notice } = this.state;
    if (!folder) return null;
    return h('section', { className: messages ? 'ch-folder-switch ch-folder-messages' : 'ch-folder-switch' },
      h('div', { className: 'ch-folder-controls' },
        h('button', { type: 'button', 'aria-pressed': messages, onClick: () => this.setMode(true) }, 'Messages'),
        h('button', { type: 'button', 'aria-pressed': !messages, onClick: () => this.setMode(false) }, 'Threads')
      ),
      messages && h('div', { className: 'ch-folder-list', ref: element => { this.list = element; } },
        loading && h('p', { role: 'status' }, 'Loading filed messages…'),
        error && h('button', { type: 'button', onClick: () => this.load(this.state.limit) }, 'Retry'),
        notice && h('p', { role: 'status' }, notice),
        !loading && !error && !rows.length && h('p', null, 'No synced messages in this folder.'),
        rows.map(row => {
          const sender = row.from?.[0];
          const numFiles = files(row).length;
          return h('button', {
            type: 'button', key: row.id, className: 'ch-folder-row',
            'aria-current': row.id === referenceId ? 'true' : undefined,
            onClick: () => this.select(row),
          },
          h('span', { className: 'ch-folder-sender' }, sender?.name || sender?.email || 'Unknown sender'),
          h('span', { className: 'ch-folder-subject' }, row.subject || '(No subject)'),
          numFiles > 0 && h('span', { title: `${numFiles} attachments`, 'aria-label': `${numFiles} attachments` }, '📎'),
          h('time', null, row.timestamp == null ? '' : time.format(new Date(row.timestamp * 1000))));
        }),
        more && h('button', { type: 'button', disabled: loading, onClick: () => this.load(this.state.limit + 150) }, 'Load older messages')
      )
    );
  }
}

let popoutMessageId;
let popoutScrolled = false;
let stopPopout;

function revealPopoutMessage() {
  if (!popoutMessageId || MessageStore.itemsLoading()) return;
  if (!MessageStore.itemIds().includes(popoutMessageId)) return;
  if (!MessageStore.items().some(message => message.id === popoutMessageId)) {
    Actions.toggleHiddenMessages();
    return;
  }
  if (!MessageStore.itemsExpandedState()[popoutMessageId]) {
    Actions.toggleMessageIdExpanded(popoutMessageId);
  }
  stopPopout?.();
  stopPopout = undefined;
}

class CrispReadingPanePadding extends MessageViewExtension {
  static renderedMessageBodyIntoDocument({ document, message, iframe }) {
    if (message?.id && message.threadId && !message.draft && AppEnv.isMainWindow()) {
      lastRenderedMessage = message;
      for (const [id, element] of renderedRows) {
        if (!element.isConnected) renderedRows.delete(id);
      }
      const element = iframe?.closest('[role="listitem"]');
      if (element) {
        renderedRows.set(message.id, element);
        if (readingScrollRequest === message.id) {
          readingScrollRequest = null;
          requestAnimationFrame(() => element.scrollIntoView({ block: 'nearest' }));
        }
      }
      for (const listener of readingListeners) listener(message);
    }
    if (message?.id === popoutMessageId && !popoutScrolled) {
      popoutScrolled = true;
      requestAnimationFrame(() => {
        iframe?.closest('[role="listitem"]')?.scrollIntoView({ block: 'start' });
      });
    }
    const area = document.getElementById('inbox-html-wrapper')
      || document.getElementById('inbox-plain-wrapper');
    if (!area) return;
    area.style.setProperty('background-color', '#f8f8f5', 'important');
    area.style.setProperty('color', '#202020', 'important');
    area.style.setProperty('padding', '12px 16px', 'important');
    area.style.setProperty('box-sizing', 'border-box');
    const view = document.defaultView;
    if (!view) return;

    const brightness = color => {
      const channels = color.match(/[\d.]+/g)?.map(Number);
      if (!channels || channels.length < 3 || channels[3] === 0) return null;
      return .213 * channels[0] + .715 * channels[1] + .072 * channels[2];
    };

    const toDarken = [];
    for (const element of area.querySelectorAll('*')) {
      const hasText = Array.from(element.childNodes).some(
        node => node.nodeType === 3 && node.textContent.trim()
      );
      if (!hasText || (brightness(view.getComputedStyle(element).color) ?? 0) < 190) continue;
      for (let parent = element; parent && area.contains(parent); parent = parent.parentElement) {
        const background = brightness(view.getComputedStyle(parent).backgroundColor);
        if (background === null) continue;
        if (background >= 200) toDarken.push(element);
        break;
      }
    }
    for (const element of toDarken) {
      element.style.setProperty('color', '#202020', 'important');
    }
  }
}

// This sync engine selects by the presence of threadIds, even when it is empty.
const folderTaskPrototype = ChangeFolderTask.prototype;
const ownSerializer = Object.getOwnPropertyDescriptor(folderTaskPrototype, 'toJSON');
const serializeFolderTask = folderTaskPrototype.toJSON;
function serializeSelectedMessages() {
  const json = serializeFolderTask.call(this);
  if (json.messageIds?.length && json.threadIds?.length === 0) delete json.threadIds;
  return json;
}

const originalUnreadFactory = MailboxPerspective.forUnread;
let unreadPrototype;
let originalUnreadThreads;

function expandUnread(perspective) {
  if (unreadPrototype || !perspective.unread) return;
  unreadPrototype = Object.getPrototypeOf(perspective);
  originalUnreadThreads = unreadPrototype.threads;
  unreadPrototype.threads = function () {
    const categories = this.accountIds.flatMap(id =>
      CategoryStore.categories(id).filter(category =>
        !['trash', 'spam', 'drafts'].includes(category.role)
      )
    );
    const expanded = originalUnreadFactory.call(MailboxPerspective, categories);
    return originalUnreadThreads.call(expanded.unread ? expanded : this);
  };
}

exports.activate = () => {
  if (AppEnv.isThreadWindow()) {
    popoutMessageId = AppEnv.getWindowProps().clientHistoryMessageId;
    popoutScrolled = false;
    ExtensionRegistry.MessageView.register(CrispReadingPanePadding);
    if (popoutMessageId) {
      stopPopout = MessageStore.listen(revealPopoutMessage);
      revealPopoutMessage();
    }
    return;
  }
  ComponentRegistry.register(ClientHistory, { role: 'MessageListSidebar:ContactCard' });
  ComponentRegistry.register(ClientFolderMessages, { location: WorkspaceStore.Location.ThreadList, modes: ['split'] });
  ExtensionRegistry.MessageView.register(CrispReadingPanePadding);
  MailboxPerspective.forUnread = function (categories) {
    const perspective = originalUnreadFactory.call(this, categories);
    expandUnread(perspective);
    return perspective;
  };
  const inbox = CategoryStore.categories().find(category => category.role === 'inbox');
  if (inbox) MailboxPerspective.forUnread([inbox]);
  Object.defineProperty(folderTaskPrototype, 'toJSON', {
    configurable: true, writable: true, value: serializeSelectedMessages,
  });
};
exports.deactivate = () => {
  if (AppEnv.isThreadWindow()) {
    stopPopout?.();
    stopPopout = undefined;
    popoutMessageId = undefined;
    ExtensionRegistry.MessageView.unregister(CrispReadingPanePadding);
    return;
  }
  MailboxPerspective.forUnread = originalUnreadFactory;
  if (unreadPrototype) unreadPrototype.threads = originalUnreadThreads;
  unreadPrototype = undefined;
  if (folderTaskPrototype.toJSON === serializeSelectedMessages) {
    if (ownSerializer) Object.defineProperty(folderTaskPrototype, 'toJSON', ownSerializer);
    else delete folderTaskPrototype.toJSON;
  }
  ExtensionRegistry.MessageView.unregister(CrispReadingPanePadding);
  ComponentRegistry.unregister(ClientHistory);
  ComponentRegistry.unregister(ClientFolderMessages);
};
