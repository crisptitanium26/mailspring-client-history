# Client History for Mailspring

An independent Mailspring add-on for working with contact history and filing individual messages. Developed for Mailspring 1.26.2 on Linux Mint. Compatibility with other versions and platforms has not been verified.

## Features

- See synced messages for the selected contact across folders in the right sidebar. Outgoing mail has a blue highlight. Hover over the subject to check whether a message is in the open folder.
- The message open in the reading pane is outlined in blue in the loaded history, independently of drag selection.
- Hover over a history row for a floating preview. Single-click to select its thread in the open folder and reveal the exact email. The focused folder row is outlined in blue. Double-click to open the native message window at that email. Select **Attachments** to see filenames.
- Click a row, then Shift-click to select a range or Ctrl-click to toggle individual rows. Drag from the history into the middle message list of an open custom IMAP folder.
- The built-in **Unread** view includes unread mail in synced folders, excluding Trash, Spam and Drafts.
- The reading pane uses an off-white background, padding and a contrast correction for light text. The contact sidebar promotion is hidden.

## Install on Linux

1. Download and extract the source ZIP or clone this repository.
2. Fully quit Mailspring from its tray menu.
3. Copy the inner `crisp-client-history` folder into `~/.config/Mailspring/packages/` (create `packages` if needed). The resulting path should end in `packages/crisp-client-history/package.json`. If you use a custom Mailspring data directory, use its `packages` folder.
4. Reopen Mailspring. Select an email and open the contact sidebar using the person icon.

To uninstall, quit Mailspring, move the add-on folder out of `packages` and reopen Mailspring.

## Filing behavior

Dropping a selection moves individual emails **on the mail server** through Mailspring's sync queue. Outgoing mail can leave Sent. The right-hand history still includes moved messages. Start with one test message and verify the result after sync.

Filing currently targets a custom IMAP folder in the same account. The add-on skips already filed messages, drafts, Trash and Spam copies, and ambiguous sources. When multiple live copies exist, it prefers Sent for outgoing mail and Inbox for other mail, and moves that source copy. The add-on reads the local Mailspring cache and does not transmit mail data to a separate service.

## License

GPL-3.0-only. See [LICENSE](LICENSE). Built for the open-source [Mailspring project](https://github.com/Foundry376/Mailspring).

## Individual messages in client folders

In Mailspring's side-by-side layout, open any regular IMAP folder and use **Messages** above the middle list. Each filed email gets its own row, even when several share a thread. Choose **Threads** for the standard Mailspring list and its bulk actions. Click an email in either Messages or Client History to link its exact row. History marks emails outside the open folder. Drag those emails into the middle list to file them. The native reading pane can still display other replies in the thread.

In Messages mode, entering a populated folder opens the newest synced email filed there and loads its contact history. Automatic opening follows Mailspring's usual mark-as-read behavior.

## Version 0.3.1

This update adds individual folder rows, automatic opening on folder entry, readable folder-list colors, hover previews, and blue linked selection between the folder list and Client History. Double-click a history row to open the corresponding email in a separate Mailspring window.
