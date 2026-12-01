# Client History for Mailspring

An independent Mailspring add-on for working with contact history and filing individual messages. Developed for Mailspring 1.26.2 on Linux Mint. Compatibility with other versions and platforms has not been verified.

## Features

- See synced messages for the selected contact across folders in the right sidebar. Outgoing mail has a blue highlight. Hover over the subject to check whether a message is in the open folder.
- Preview a message in a floating window. Select **Attachments** to see filenames.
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
