# Remote Typist Review Eyes

Unpacked Chrome extension installed once on the friend PC.

## Role

- **Eyes only**: reads the already-open tab (file name, visible lines, positions, selection).
- Never moves the cursor and never edits the page.
- Talks to `review-bot` over **WebSocket** `ws://127.0.0.1:8791`.

## Why WebSocket (not native messaging)

Native messaging needs a registered host binary and OS manifest. A localhost WebSocket keeps the same loopback trust model as the job HTTP API, works with an unpacked extension, and is easier to update across Windows and Linux.

## Install

1. Start `review-bot` (`npm start` in `runtimes/review-bot`).
2. Chrome → Extensions → Developer mode → Load unpacked → select this folder.
3. Open the GitHub or pad tab to review; leave it visible.
