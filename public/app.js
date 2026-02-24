const providerSelect = document.getElementById('providerSelect');
const modelInput = document.getElementById('modelInput');
const apiKeyInput = document.getElementById('apiKeyInput');
const ideaInput = document.getElementById('ideaInput');
const generateBtn = document.getElementById('generateBtn');
const runBtn = document.getElementById('runBtn');
const forceStartBtn = document.getElementById('forceStartBtn');
const manualFixBtn = document.getElementById('manualFixBtn');
const autoFixToggle = document.getElementById('autoFixToggle');
const maxAttemptsInput = document.getElementById('maxAttemptsInput');
const codeArea = document.getElementById('codeArea');
const gameFrame = document.getElementById('gameFrame');
const statusLog = document.getElementById('statusLog');
const activeModelLabel = document.getElementById('activeModelLabel');
const runtimeState = document.getElementById('runtimeState');

const DEFAULT_MODELS = {
  openai: 'gpt-5.2-codex',
  anthropic: 'claude-3-7-sonnet-latest',
  gemini: 'gemini-2.0-flash'
};

const STORAGE_KEY = 'game-maker-studio:v1';

const state = {
  busy: false,
  fixing: false,
  runId: 0,
  autoFixAttempts: 0,
  keyboardTipShown: false,
  lastErrorReport: '',
  lastAutoFixFingerprint: '',
  modelByProvider: { ...DEFAULT_MODELS },
  apiKeyByProvider: {
    openai: '',
    anthropic: '',
    gemini: ''
  }
};

const STARTER_GAME = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Starter Game</title>
    <style>
      :root {
        color-scheme: dark;
      }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial;
        background: radial-gradient(circle at top, #133159, #050b17 60%);
        color: #f1f6ff;
      }
      .card {
        width: min(90vw, 580px);
        background: rgba(18, 35, 64, 0.75);
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-radius: 16px;
        padding: 24px;
      }
      h1 {
        margin: 0 0 10px;
      }
      p {
        margin: 0;
        line-height: 1.5;
      }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Game Preview</h1>
      <p>Enter a game idea, click Generate Game, then play it here.</p>
    </div>
  </body>
</html>`;

initialize();

function initialize() {
  hydrateFromStorage();
  enforceOpenAICodexPolicy();
  bindEvents();

  if (!codeArea.value.trim()) {
    codeArea.value = STARTER_GAME;
  }

  runCurrentCode({ resetFixState: true });
  logStatus('Ready. Generate a game to begin.', 'info');
}

function bindEvents() {
  providerSelect.addEventListener('change', () => {
    const provider = providerSelect.value;
    const providerModel = resolveModelForProvider(provider, state.modelByProvider[provider]);
    const providerKey = state.apiKeyByProvider[provider] || '';
    modelInput.value = providerModel;
    modelInput.placeholder = DEFAULT_MODELS[provider];
    apiKeyInput.value = providerKey;
    persistToStorage();
  });

  modelInput.addEventListener('input', () => {
    const provider = providerSelect.value;
    state.modelByProvider[provider] = modelInput.value.trim() || DEFAULT_MODELS[provider];
    persistToStorage();
  });

  apiKeyInput.addEventListener('input', () => {
    state.apiKeyByProvider[providerSelect.value] = apiKeyInput.value.trim();
    persistToStorage();
  });

  ideaInput.addEventListener('input', persistToStorage);
  autoFixToggle.addEventListener('change', persistToStorage);
  maxAttemptsInput.addEventListener('input', persistToStorage);
  codeArea.addEventListener('input', persistToStorage);

  generateBtn.addEventListener('click', generateGame);
  runBtn.addEventListener('click', () => {
    runCurrentCode({ resetFixState: true });
    logStatus('Running current code.', 'info');
  });

  forceStartBtn.addEventListener('click', () => {
    const sent = sendGameCommand('force-start');
    if (!sent) {
      logStatus('No active game frame to force-start. Run the game first.', 'warn');
      return;
    }
    gameFrame.focus();
    logStatus('Sent force-start command to game frame.', 'info');
  });

  manualFixBtn.addEventListener('click', async () => {
    if (!state.lastErrorReport) {
      logStatus('No runtime error report yet. Run the game first.', 'warn');
      return;
    }
    await requestFix({ reason: 'manual' });
  });

  window.addEventListener('message', onRuntimeMessage);
}

function hydrateFromStorage() {
  let parsed;
  try {
    parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    parsed = {};
  }

  providerSelect.value = parsed.provider || 'openai';

  state.modelByProvider = {
    ...DEFAULT_MODELS,
    ...(parsed.modelByProvider || {})
  };

  state.apiKeyByProvider = {
    openai: '',
    anthropic: '',
    gemini: '',
    ...(parsed.apiKeyByProvider || {})
  };

  const activeProvider = providerSelect.value;
  modelInput.value = state.modelByProvider[activeProvider] || DEFAULT_MODELS[activeProvider];
  modelInput.placeholder = DEFAULT_MODELS[activeProvider];
  apiKeyInput.value = state.apiKeyByProvider[activeProvider] || '';

  ideaInput.value = typeof parsed.idea === 'string' ? parsed.idea : '';
  codeArea.value = typeof parsed.code === 'string' ? parsed.code : '';
  autoFixToggle.checked = parsed.autoFixEnabled !== false;

  const attempts = Number(parsed.maxAttempts || 3);
  maxAttemptsInput.value = String(clampAttempts(attempts));
}

function persistToStorage() {
  const provider = providerSelect.value;
  state.modelByProvider[provider] = resolveModelForProvider(provider, modelInput.value.trim());
  state.apiKeyByProvider[provider] = apiKeyInput.value.trim();

  const payload = {
    provider,
    modelByProvider: state.modelByProvider,
    apiKeyByProvider: state.apiKeyByProvider,
    idea: ideaInput.value,
    code: codeArea.value,
    autoFixEnabled: autoFixToggle.checked,
    maxAttempts: clampAttempts(Number(maxAttemptsInput.value || 3))
  };

  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
}

async function generateGame() {
  const idea = ideaInput.value.trim();
  if (!idea) {
    logStatus('Add a game idea before generating.', 'warn');
    return;
  }

  if (state.busy || state.fixing) {
    return;
  }

  const provider = providerSelect.value;
  const requestedModel = modelInput.value.trim();
  const model = resolveModelForProvider(provider, requestedModel);
  const apiKey = apiKeyInput.value.trim();

  if (provider === 'openai' && requestedModel && model !== requestedModel) {
    logStatus(`OpenAI connector enforces Codex model; using ${model}.`, 'warn');
  }

  try {
    setBusy(true);
    setRuntimeState('Generating game', 'warn');
    logStatus(`Generating with ${provider}/${model}...`, 'info');

    const response = await fetch('/api/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        provider,
        model,
        apiKey,
        idea
      })
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || 'Generation failed.');
    }

    const normalizedGeneratedHtml = normalizePossiblyWrappedHtml(payload.html);
    if (!normalizedGeneratedHtml) {
      throw new Error('Model returned non-runnable code format. Try generating again.');
    }

    if (normalizedGeneratedHtml !== String(payload.html || '').trim()) {
      logStatus('Recovered runnable HTML from wrapped model output.', 'warn');
    }

    codeArea.value = normalizedGeneratedHtml;
    persistToStorage();

    activeModelLabel.textContent = `${provider}/${payload.model || model}`;
    logStatus(`Generated: ${payload.title || 'Untitled Game'}`, 'success');
    if (payload.quality && payload.quality.playable === false) {
      logStatus(
        `Quality gate warning: missing playable signals (${(payload.quality.missing || []).join(', ') || 'unknown'}).`,
        'warn'
      );
    }

    runCurrentCode({ resetFixState: true });
  } catch (error) {
    setRuntimeState('Generation failed', 'bad');
    logStatus(error.message || 'Generation failed.', 'error');
  } finally {
    setBusy(false);
  }
}

function runCurrentCode({ resetFixState }) {
  let html = codeArea.value.trim();
  if (!html) {
    logStatus('No code to run.', 'warn');
    return;
  }

  if (resetFixState) {
    state.autoFixAttempts = 0;
    state.lastAutoFixFingerprint = '';
  }

  const normalizedHtml = normalizePossiblyWrappedHtml(html);
  if (normalizedHtml) {
    if (normalizedHtml !== html) {
      codeArea.value = normalizedHtml;
      persistToStorage();
      logStatus('Recovered runnable HTML from wrapped response.', 'warn');
    }
    html = normalizedHtml;
  } else if (looksLikeWrappedJsonResponse(html)) {
    setRuntimeState('Invalid output', 'bad');
    logStatus('Game code is wrapped JSON instead of HTML. Regenerate or run Fix.', 'error');
    return;
  }

  const newRunId = ++state.runId;
  const preparedHtml = injectRuntimeBridge(html, newRunId);
  gameFrame.srcdoc = preparedHtml;
  gameFrame.focus();

  if (!state.keyboardTipShown) {
    logStatus('Tip: click inside the game frame if keyboard controls do not respond.', 'info');
    state.keyboardTipShown = true;
  }

  setRuntimeState('Running', 'warn');
}

function injectRuntimeBridge(sourceHtml, runId) {
  const bridgeScript = buildRuntimeBridge(runId);
  const html = String(sourceHtml || '');

  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}\n${bridgeScript}`);
  }

  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (match) => `${match}\n<head>${bridgeScript}</head>`);
  }

  return `<!doctype html><html><head>${bridgeScript}</head><body>${html}</body></html>`;
}

function buildRuntimeBridge(runId) {
  const scriptContent = `
    (function () {
      var RUN_ID = ${JSON.stringify(runId)};
      var startActionTriggered = false;
      function safeSerialize(value) {
        if (typeof value === 'string') return value;
        try { return JSON.stringify(value); } catch (_) { return String(value); }
      }
      function send(type, payload) {
        try {
          parent.postMessage(
            Object.assign({ source: 'game-maker-runtime', type: type, runId: RUN_ID }, payload || {}),
            '*'
          );
        } catch (_) {}
      }

      function normalizeLabel(element) {
        if (!element) return '';
        var text = String(
          element.getAttribute('aria-label') ||
          element.textContent ||
          element.value ||
          element.id ||
          ''
        ).replace(/\\s+/g, ' ').trim();
        return text.slice(0, 60);
      }

      function getActionButtons() {
        try {
          return Array.prototype.slice.call(
            document.querySelectorAll('button, [role=\"button\"], input[type=\"button\"], input[type=\"submit\"]')
          );
        } catch (_) {
          return [];
        }
      }

      function isStartLikeButton(element) {
        var label = normalizeLabel(element).toLowerCase();
        var idClass = String((element && element.id) || '') + ' ' + String((element && element.className) || '');
        var haystack = (label + ' ' + idClass).toLowerCase();
        return /(start|play|begin|resume|continue|go|retry|restart|again)/.test(haystack);
      }

      function invokeKnownGameFunctions() {
        var names = [
          'startGame', 'start', 'beginGame', 'begin', 'playGame', 'play',
          'resumeGame', 'retry', 'restartGame', 'restart', 'initGame', 'init'
        ];
        var called = 0;
        for (var i = 0; i < names.length; i += 1) {
          var fnName = names[i];
          try {
            if (typeof window[fnName] === 'function') {
              window[fnName]();
              called += 1;
            }
          } catch (_) {}
        }
        return called;
      }

      function hideIntroOverlays() {
        var selectors = [
          '#instructions', '#instruction', '#start-screen', '#startScreen', '#intro', '#overlay', '#menu', '#splash',
          '.instructions', '.instruction', '.start-screen', '.startScreen', '.intro', '.overlay', '.menu', '.splash',
          '.modal', '.dialog'
        ];
        var hidden = 0;

        for (var i = 0; i < selectors.length; i += 1) {
          var nodes = [];
          try {
            nodes = document.querySelectorAll(selectors[i]);
          } catch (_) {
            nodes = [];
          }

          for (var j = 0; j < nodes.length; j += 1) {
            var node = nodes[j];
            if (!node || node.__gmWasHidden) {
              continue;
            }
            try {
              var style = window.getComputedStyle(node);
              var visible = style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
              if (!visible) {
                continue;
              }
              node.__gmWasHidden = true;
              node.style.display = 'none';
              hidden += 1;
            } catch (_) {}
          }
        }

        return hidden;
      }

      function ensureClickableStyles() {
        try {
          if (document.getElementById('gm-button-repair-style')) return;
          var style = document.createElement('style');
          style.id = 'gm-button-repair-style';
          style.textContent =
            'button,[role=\"button\"],input[type=\"button\"],input[type=\"submit\"]{pointer-events:auto!important;cursor:pointer!important;}';
          document.head.appendChild(style);
        } catch (_) {}
      }

      function repairButtons() {
        ensureClickableStyles();
        var buttons = getActionButtons();
        var repaired = 0;

        for (var i = 0; i < buttons.length; i += 1) {
          var button = buttons[i];
          if (!button || button.__gmPatched) {
            continue;
          }
          button.__gmPatched = true;
          repaired += 1;

          try {
            button.style.pointerEvents = 'auto';
            if (!button.hasAttribute('tabindex')) {
              button.setAttribute('tabindex', '0');
            }
          } catch (_) {}

          (function (target) {
            target.addEventListener('click', function () {
              var called = 0;
              var hidden = 0;
              if (isStartLikeButton(target)) {
                called = invokeKnownGameFunctions();
                hidden = hideIntroOverlays();
                startActionTriggered = true;
              }
              send('button-click', {
                label: normalizeLabel(target),
                startLike: isStartLikeButton(target),
                functionsCalled: called,
                overlaysHidden: hidden
              });
            });
          })(button);
        }

        if (repaired > 0) {
          send('button-repair-report', { repairedButtons: repaired });
        }
      }

      function forceStart() {
        repairButtons();
        var buttons = getActionButtons();
        var preferred = null;

        for (var i = 0; i < buttons.length; i += 1) {
          if (isStartLikeButton(buttons[i])) {
            preferred = buttons[i];
            break;
          }
        }
        if (!preferred && buttons.length > 0) {
          preferred = buttons[0];
        }

        var clickedLabel = '';
        if (preferred) {
          clickedLabel = normalizeLabel(preferred);
          try {
            preferred.click();
          } catch (_) {}
        }

        var functionsCalled = invokeKnownGameFunctions();
        var overlaysHidden = hideIntroOverlays();
        startActionTriggered = true;

        send('host-command-result', {
          command: 'force-start',
          clickedLabel: clickedLabel,
          functionsCalled: functionsCalled,
          overlaysHidden: overlaysHidden
        });
      }

      window.addEventListener('message', function (event) {
        var payload = event && event.data ? event.data : null;
        if (!payload || payload.source !== 'game-maker-host') {
          return;
        }
        if (Number(payload.runId) !== RUN_ID) {
          return;
        }
        if (payload.command === 'force-start') {
          forceStart();
        }
      });

      window.addEventListener('error', function (event) {
        send('runtime-error', {
          message: String(event && event.message ? event.message : 'Unknown runtime error'),
          stack: event && event.error && event.error.stack ? String(event.error.stack) : '',
          filename: String(event && event.filename ? event.filename : ''),
          lineno: Number(event && event.lineno ? event.lineno : 0),
          colno: Number(event && event.colno ? event.colno : 0)
        });
      });

      window.addEventListener('unhandledrejection', function (event) {
        var reason = event && event.reason ? event.reason : 'Unhandled promise rejection';
        send('unhandled-rejection', {
          message: safeSerialize(reason),
          stack: reason && reason.stack ? String(reason.stack) : ''
        });
      });

      var originalConsoleError = console.error && console.error.bind(console);
      console.error = function () {
        var args = Array.prototype.slice.call(arguments).map(safeSerialize).join(' ');
        send('console-error', { message: args });
        if (originalConsoleError) {
          originalConsoleError.apply(console, arguments);
        }
      };

      function bootstrapButtonRepair() {
        repairButtons();
        setTimeout(repairButtons, 700);
        setTimeout(function () {
          if (startActionTriggered) {
            return;
          }
          var buttons = getActionButtons();
          for (var i = 0; i < buttons.length; i += 1) {
            if (!isStartLikeButton(buttons[i])) {
              continue;
            }
            try {
              buttons[i].click();
              startActionTriggered = true;
              send('host-command-result', {
                command: 'auto-start',
                clickedLabel: normalizeLabel(buttons[i]),
                functionsCalled: invokeKnownGameFunctions(),
                overlaysHidden: hideIntroOverlays()
              });
            } catch (_) {}
            break;
          }
        }, 1400);
      }

      if (document.readyState === 'complete' || document.readyState === 'interactive') {
        bootstrapButtonRepair();
      } else {
        document.addEventListener('DOMContentLoaded', bootstrapButtonRepair);
      }

      send('runtime-ready', { message: 'Game runtime ready', buttons: getActionButtons().length });
    })();
  `;

  return `<script>${scriptContent.replace(/<\/(script)/gi, '<\\/$1')}</script>`;
}

async function onRuntimeMessage(event) {
  const payload = event.data;
  if (!payload || payload.source !== 'game-maker-runtime') {
    return;
  }

  if (Number(payload.runId) !== state.runId) {
    return;
  }

  if (payload.type === 'host-command-result') {
    if (payload.command === 'force-start' || payload.command === 'auto-start') {
      const parts = [];
      if (payload.clickedLabel) {
        parts.push(`clicked "${payload.clickedLabel}"`);
      }
      if (payload.functionsCalled > 0) {
        parts.push(`called ${payload.functionsCalled} game function(s)`);
      }
      if (payload.overlaysHidden > 0) {
        parts.push(`hid ${payload.overlaysHidden} overlay(s)`);
      }

      logStatus(
        parts.length > 0
          ? `${payload.command === 'auto-start' ? 'Auto-start' : 'Force-start'} result: ${parts.join(', ')}.`
          : `${payload.command === 'auto-start' ? 'Auto-start' : 'Force-start'} ran, but no obvious start action was found.`,
        parts.length > 0 ? 'success' : 'warn'
      );
    }
    return;
  }

  if (payload.type === 'button-repair-report' && payload.repairedButtons > 0) {
    logStatus(`Runtime patched ${payload.repairedButtons} button(s) for interactivity.`, 'info');
    return;
  }

  if (payload.type === 'runtime-ready') {
    setRuntimeState('Running', 'good');
    return;
  }

  if (payload.type === 'console-error') {
    logStatus(`console.error: ${truncate(payload.message, 160)}`, 'warn');
    return;
  }

  if (payload.type === 'runtime-error' || payload.type === 'unhandled-rejection') {
    const report = formatErrorReport(payload);
    state.lastErrorReport = report;

    setRuntimeState('Runtime error', 'bad');
    logStatus(`Runtime error: ${truncate(payload.message || 'Unknown error', 180)}`, 'error');

    if (autoFixToggle.checked) {
      await requestFix({ reason: 'auto' });
    }
  }
}

function formatErrorReport(payload) {
  const lines = [
    `Type: ${payload.type || 'runtime-error'}`,
    `Message: ${payload.message || 'Unknown runtime error'}`
  ];

  if (payload.filename) {
    lines.push(`File: ${payload.filename}:${payload.lineno || 0}:${payload.colno || 0}`);
  }

  if (payload.stack) {
    lines.push('Stack:');
    lines.push(String(payload.stack));
  }

  return lines.join('\n');
}

async function requestFix({ reason }) {
  if (state.fixing || state.busy) {
    return;
  }

  if (!state.lastErrorReport) {
    return;
  }

  const maxAttempts = clampAttempts(Number(maxAttemptsInput.value || 3));

  if (reason === 'auto' && state.autoFixAttempts >= maxAttempts) {
    logStatus(`Auto-fix stopped after ${maxAttempts} attempts.`, 'warn');
    return;
  }

  const currentCode = codeArea.value.trim();
  const normalizedCurrentHtml = normalizePossiblyWrappedHtml(currentCode);
  const htmlForFix = normalizedCurrentHtml || currentCode;

  if (normalizedCurrentHtml && normalizedCurrentHtml !== currentCode) {
    codeArea.value = normalizedCurrentHtml;
    persistToStorage();
    logStatus('Normalized wrapped code before requesting fix.', 'warn');
  }

  const errorFingerprint = buildErrorFingerprint(state.lastErrorReport, htmlForFix);
  if (reason === 'auto' && errorFingerprint === state.lastAutoFixFingerprint) {
    logStatus('Duplicate error detected; waiting for new signal before another auto-fix.', 'warn');
    return;
  }

  const provider = providerSelect.value;
  const requestedModel = modelInput.value.trim();
  const model = resolveModelForProvider(provider, requestedModel);
  const apiKey = apiKeyInput.value.trim();

  if (provider === 'openai' && requestedModel && model !== requestedModel) {
    logStatus(`OpenAI connector enforces Codex model; using ${model}.`, 'warn');
  }

  try {
    state.fixing = true;
    let attemptLabel = 'manual';
    if (reason === 'auto') {
      state.autoFixAttempts += 1;
      attemptLabel = `${state.autoFixAttempts}/${maxAttempts}`;
      state.lastAutoFixFingerprint = errorFingerprint;
    }

    setRuntimeState(reason === 'auto' ? `Fixing ${attemptLabel}` : 'Fixing manually', 'warn');
    logStatus(
      reason === 'auto'
        ? `Fix attempt ${attemptLabel}: sending runtime error to ${provider}/${model}.`
        : `Manual fix: sending runtime error to ${provider}/${model}.`,
      'info'
    );

    const response = await fetch('/api/fix', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        provider,
        model,
        apiKey,
        html: htmlForFix,
        errorReport: state.lastErrorReport
      })
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || 'Fix request failed.');
    }

    const nextHtml = normalizePossiblyWrappedHtml(payload.html);
    if (!nextHtml) {
      throw new Error('Fix model returned non-runnable output.');
    }

    if (nextHtml === htmlForFix) {
      logStatus('Model returned unchanged code; stopped this fix cycle.', 'warn');
      setRuntimeState('Unchanged fix', 'bad');
      return;
    }

    codeArea.value = nextHtml;
    persistToStorage();

    activeModelLabel.textContent = `${provider}/${payload.model || model}`;
    logStatus('Applied fix and re-running game.', 'success');
    if (payload.quality && payload.quality.playable === false) {
      logStatus(
        `Fix returned weak playability signals (${(payload.quality.missing || []).join(', ') || 'unknown'}).`,
        'warn'
      );
    }

    runCurrentCode({ resetFixState: false });
  } catch (error) {
    setRuntimeState('Fix failed', 'bad');
    logStatus(error.message || 'Fix failed.', 'error');
  } finally {
    state.fixing = false;
  }
}

function setBusy(value) {
  state.busy = Boolean(value);
  generateBtn.disabled = state.busy;
  runBtn.disabled = state.busy;
  forceStartBtn.disabled = state.busy;
  manualFixBtn.disabled = state.busy;
}

function sendGameCommand(command, payload = {}) {
  if (!gameFrame || !gameFrame.contentWindow) {
    return false;
  }

  try {
    gameFrame.contentWindow.postMessage(
      {
        source: 'game-maker-host',
        command,
        runId: state.runId,
        ...payload
      },
      '*'
    );
    return true;
  } catch {
    return false;
  }
}

function resolveModelForProvider(provider, modelInputValue) {
  const candidate = String(modelInputValue || '').trim();
  if (provider === 'openai') {
    if (!candidate) {
      return DEFAULT_MODELS.openai;
    }
    if (!/codex/i.test(candidate)) {
      return DEFAULT_MODELS.openai;
    }
    return candidate;
  }
  return candidate || DEFAULT_MODELS[provider];
}

function enforceOpenAICodexPolicy() {
  const normalized = resolveModelForProvider('openai', state.modelByProvider.openai);
  state.modelByProvider.openai = normalized;

  if (providerSelect.value === 'openai') {
    modelInput.value = normalized;
    modelInput.placeholder = DEFAULT_MODELS.openai;
  }
}

function setRuntimeState(text, tone) {
  runtimeState.textContent = text;
  runtimeState.classList.remove('good', 'warn', 'bad');
  runtimeState.classList.add(tone || 'good');
}

function logStatus(message, level) {
  const li = document.createElement('li');
  const now = new Date();
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  li.textContent = `[${time}] ${message}`;

  if (level === 'error') {
    li.style.borderLeftColor = 'rgba(255, 95, 87, 0.9)';
  }

  if (level === 'warn') {
    li.style.borderLeftColor = 'rgba(255, 217, 59, 0.9)';
  }

  if (level === 'success') {
    li.style.borderLeftColor = 'rgba(87, 214, 141, 0.9)';
  }

  statusLog.prepend(li);

  while (statusLog.children.length > 60) {
    statusLog.removeChild(statusLog.lastChild);
  }
}

function buildErrorFingerprint(report, html) {
  const shortReport = String(report || '').slice(0, 280);
  const shortHtml = String(html || '').slice(0, 280);
  return `${shortReport}::${shortHtml}`;
}

function normalizePossiblyWrappedHtml(input) {
  const raw = stripSingleOuterFence(String(input || '').trim());
  if (!raw) {
    return '';
  }

  if (looksLikeWrappedJsonResponse(raw)) {
    const parsed = tryParseJson(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.html === 'string') {
      const candidate = stripSingleOuterFence(parsed.html.trim());
      if (looksLikeHtmlDocument(candidate)) {
        return extractHtmlDocumentFromMixedText(candidate);
      }
    }

    const extractedHtml = extractJsonStringField(raw, 'html');
    if (looksLikeHtmlDocument(extractedHtml)) {
      return extractHtmlDocumentFromMixedText(extractedHtml);
    }

    return '';
  }

  if (looksLikeHtmlDocument(raw)) {
    return extractHtmlDocumentFromMixedText(raw);
  }

  const fencedHtml = extractHtmlFence(raw);
  if (looksLikeHtmlDocument(fencedHtml)) {
    return extractHtmlDocumentFromMixedText(fencedHtml);
  }

  return '';
}

function looksLikeHtmlDocument(text) {
  return /<!doctype html>|<html[\s>]/i.test(String(text || ''));
}

function looksLikeWrappedJsonResponse(text) {
  const value = String(text || '').trim();
  return value.startsWith('{') && /"html"\s*:/.test(value);
}

function extractHtmlFence(text) {
  const match = String(text || '').match(/```html\s*([\s\S]*?)```/i);
  if (!match) {
    return '';
  }
  return String(match[1] || '').trim();
}

function extractHtmlDocumentFromMixedText(text) {
  const source = String(text || '').trim();
  if (!source) {
    return '';
  }

  const doctypeIndex = source.search(/<!doctype html>/i);
  const htmlIndex = source.search(/<html[\s>]/i);
  let start = -1;

  if (doctypeIndex >= 0 && htmlIndex >= 0) {
    start = Math.min(doctypeIndex, htmlIndex);
  } else {
    start = Math.max(doctypeIndex, htmlIndex);
  }

  if (start < 0) {
    return '';
  }

  const tail = source.slice(start).trim();
  const closeMatch = /<\/html>/i.exec(tail);
  if (!closeMatch) {
    return tail;
  }

  const end = closeMatch.index + closeMatch[0].length;
  return tail.slice(0, end).trim();
}

function extractJsonStringField(text, fieldName) {
  const source = String(text || '');
  const pattern = new RegExp(`"${escapeRegExp(fieldName)}"\\s*:\\s*"`, 'i');
  const match = pattern.exec(source);
  if (!match) {
    return '';
  }

  let cursor = match.index + match[0].length;
  let token = '';
  let escaped = false;

  while (cursor < source.length) {
    const char = source[cursor];
    if (escaped) {
      token += `\\${char}`;
      escaped = false;
      cursor += 1;
      continue;
    }

    if (char === '\\') {
      escaped = true;
      cursor += 1;
      continue;
    }

    if (char === '"') {
      try {
        return JSON.parse(`"${token}"`).trim();
      } catch {
        return '';
      }
    }

    token += char;
    cursor += 1;
  }

  return '';
}

function tryParseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function stripSingleOuterFence(text) {
  const trimmed = String(text || '').trim();
  const fullFence = /^```([a-zA-Z0-9_-]*)\s*([\s\S]*?)```$/;
  const match = trimmed.match(fullFence);
  if (!match) {
    return trimmed;
  }
  return String(match[2] || '').trim();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function clampAttempts(value) {
  if (!Number.isFinite(value)) {
    return 3;
  }

  return Math.min(10, Math.max(1, Math.round(value)));
}

function truncate(text, maxLength) {
  const value = String(text || '');
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength - 3)}...`;
}
