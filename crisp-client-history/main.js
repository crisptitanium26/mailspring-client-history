'use strict';

const {
  AccountStore, Actions, CategoryStore, ChangeFolderTask, ComponentRegistry, DatabaseStore,
  ExtensionRegistry, FocusedContentStore, Folder,
  FocusedPerspectiveStore, MailboxPerspective, Message, MessageViewExtension, React,
} = require('mailspring-exports');
const { HISTORY_SQL, PAGE_SIZE, email, files, folderStatus } = require('./history');

const { selectMessages, planMoves } = require('./filing');
const h = React.createElement;
const DRAG_TYPE = 'application/x-crisp-client-history';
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

  state = { rows: [], more: false, loading: true, error: false, attachments: false, preview: null, selected: [], notice: '' };
  request = 0;
  previewRequest = 0;

  componentDidMount() {
    this.stopFolder = FocusedPerspectiveStore.listen(() => this.forceUpdate());
    this.stopFocus = FocusedContentStore.listen(() => {
      if (this.account() !== this.accountId) this.reset();
    });
    this.stopDatabase = DatabaseStore.listen(change => {
      if (change.objectClass !== Message) return;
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
  }

  componentDidUpdate(previousProps) {
    if (previousProps.contact.email !== this.props.contact.email) this.reset();
  }

  componentWillUnmount() {
    this.unmounted = true;
    document.removeEventListener('dragover', this.onDragOver, true);
    document.removeEventListener('drop', this.onDrop, true);
    this.endDrag();
    this.request++;
    this.previewRequest++;
    clearTimeout(this.timer);
    this.stopFolder();
    this.stopFocus();
    this.stopDatabase();
  }

  account() {
    return FocusedContentStore.focused('thread')?.accountId;
  }

  reset() {
    clearTimeout(this.timer);
    this.previewRequest++;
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
    if (!event.shiftKey && !toggle) this.preview(row);
  }

  startDrag(event, row, visible) {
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
    return h('li', { key: row.id },
      h('button', {
        type: 'button',
        className: outgoing ? 'ch-row ch-outgoing' : 'ch-row',
        'aria-pressed': this.state.selected.includes(row.id),
        draggable: true,
        onClick: event => this.chooseRow(event, row, visible),
        onDragStart: event => this.startDrag(event, row, visible),
        onDragEnd: this.endDrag,
      },
        h('span', { className: 'ch-row-meta' },
          h('strong', { title: direction }, direction),
          h('time', null, row.timestamp == null ? 'Date unknown' : time.format(new Date(row.timestamp * 1000)))
        ),
        h('span', { className: 'ch-subject', title: status }, row.subject || '(No subject)'),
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
      preview && h('div', { className: 'ch-preview' },
        h('button', { type: 'button', onClick: () => {
          this.previewRequest++;
          this.setState({ preview: null });
        } }, 'Close preview'),
        h('strong', null, preview.row.subject || '(No subject)'),
        attachments && h('span', null, files(preview.row).join(' · ')),
        h('div', { className: 'ch-preview-text' }, preview.text)
      ),
      error && h('p', { role: 'alert' }, 'Could not load client history. Use Refresh to try again.'),
      loading && h('p', { role: 'status' }, 'Loading history…'),
      !loading && !error && !visible.length && h('p', null,
        attachments && more ? 'No attachments in these messages. Load older messages to check further.' :
          attachments ? 'No attachments in the synced history.' : 'No synced messages for this contact.'),
      h('ol', null, visible.map(row => this.renderRow(row, folder, visible))),
      this.state.notice && h('p', { role: 'status' }, this.state.notice),
      more && h('button', { type: 'button', disabled: loading, onClick: () => this.load(rows.length) }, 'Load older messages')
    );
  }
}

class CrispReadingPanePadding extends MessageViewExtension {
  static renderedMessageBodyIntoDocument({ document }) {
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
  ComponentRegistry.register(ClientHistory, { role: 'MessageListSidebar:ContactCard' });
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
  MailboxPerspective.forUnread = originalUnreadFactory;
  if (unreadPrototype) unreadPrototype.threads = originalUnreadThreads;
  unreadPrototype = undefined;
  if (folderTaskPrototype.toJSON === serializeSelectedMessages) {
    if (ownSerializer) Object.defineProperty(folderTaskPrototype, 'toJSON', ownSerializer);
    else delete folderTaskPrototype.toJSON;
  }
  ExtensionRegistry.MessageView.unregister(CrispReadingPanePadding);
  ComponentRegistry.unregister(ClientHistory);
};
