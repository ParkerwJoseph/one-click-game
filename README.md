# Game Maker AI Studio

Web app for generating playable browser games with OpenAI, Anthropic, or Gemini, running them inside the site, and auto-fixing runtime errors through the selected model.

## Features

- Provider switcher: `OpenAI`, `Anthropic`, `Gemini`
- Prompt-to-game generation (single-file HTML/CSS/JS game output)
- In-site game runner using a sandboxed `iframe`
- Runtime error capture from inside the game
- Auto-fix loop: send error + current code to AI, patch, re-run
- Manual fix button and configurable max auto-fix attempts
- Persistent local UI settings (`localStorage`)

## Setup

1. Install dependencies:

```bash
npm install
```

2. Create env file:

```bash
cp .env.example .env
```

3. Add one or more API keys in `.env`, or paste key(s) in the web UI.

4. Start server:

```bash
npm start
```

5. Open:

- [http://localhost:3000](http://localhost:3000)

## Usage

1. Pick provider + model.
2. Enter game idea.
3. Click **Generate Game**.
4. Play in the embedded frame.
5. If runtime errors happen, auto-fix will attempt repairs and re-run.

## Notes

- Generated code runs in an iframe sandbox (`allow-scripts`, `allow-modals`, `allow-pointer-lock`).
- Auto-fix relies on runtime errors being surfaced by `window.onerror` / `unhandledrejection`.
- If a provider returns wrapped JSON (`{"title":...,"html":"..."}`), the app now auto-extracts runnable HTML before run/fix.
- If provider output is malformed, generation/fix now performs one automatic retry with stricter HTML-only instructions.
- Generation/fix includes a playability quality gate (input + loop/state + runnable script checks) with auto-upgrade retries.
- Live runtime applies button-interaction repairs and includes a **Force Start / Fix Buttons** fallback command.
- OpenAI (ChatGPT) connector is enforced to use a Codex model (default: `gpt-5.2-codex`).
- For production use, add auth/rate limits and stronger isolation for untrusted code execution.
