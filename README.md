# Prompt Queue Sender

Queue prompts in ChatGPT while a response is still streaming, then send them automatically when ChatGPT is ready.

## What it does

- Detects when ChatGPT is busy (streaming in progress).
- Intercepts `Enter` while busy and stores your prompt in a local queue instead of trying to send immediately.
- Splits stacked prompts by blank lines (2+ newlines) and queues each one.
- Automatically flushes the oldest queued prompt as soon as sending becomes available.
- Shows queue length on the extension badge.
- Provides a popup to:
  - View queued prompts
  - Delete individual prompts
  - Clear the queue
  - Trigger `Send oldest now`

## Browser support

This project is a **Chromium extension** and is intended for:

- Google Chrome
- Microsoft Edge
- Other Chromium-based browsers

## Load the extension locally

### Chrome

1. Download or clone this repository.
2. Open `chrome://extensions`.
3. Enable **Developer mode** (top-right).
4. Click **Load unpacked**.
5. Select this project folder (`prompt-queue-extension`).
6. Open `https://chatgpt.com` and start using it.

### Edge

1. Download or clone this repository.
2. Open `edge://extensions`.
3. Enable **Developer mode** (left sidebar).
4. Click **Load unpacked**.
5. Select this project folder (`prompt-queue-extension`).
6. Open `https://chatgpt.com` and start using it.

## How to use

1. Go to ChatGPT.
2. Send a prompt normally.
3. While ChatGPT is still streaming, type another prompt and press `Enter`.
4. The prompt is queued automatically.
5. Open the extension popup to monitor/manage the queue.

## Permissions

- `storage`: Stores queued prompts locally.
- `tabs`: Lets the popup communicate with the active ChatGPT tab.
- Host permissions:
  - `https://chatgpt.com/*`
  - `https://chat.openai.com/*`

## Development notes

- No build step required.
- Main files:
  - `manifest.json`
  - `contentScript.js`
  - `background.js`
  - `popup.html`, `popup.css`, `popup.js`

## Troubleshooting

- If the extension does not react on ChatGPT, refresh the ChatGPT tab after loading/reloading the extension.
- If UI changes in ChatGPT break selectors, reload the extension and test again.
- Use the popup **Refresh** button to update status if needed.

## License

MIT. See [LICENSE](LICENSE).
