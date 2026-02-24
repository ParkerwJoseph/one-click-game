const path = require('path');
const express = require('express');
const dotenv = require('dotenv');

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);

const PROVIDER_DEFAULT_MODELS = {
  openai: process.env.OPENAI_MODEL || 'gpt-5.2-codex',
  anthropic: process.env.ANTHROPIC_MODEL || 'claude-3-7-sonnet-latest',
  gemini: process.env.GEMINI_MODEL || 'gemini-2.0-flash'
};

const PROVIDER_LABELS = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini'
};

const BASE_SYSTEM_PROMPT = [
  'You are a senior browser game engineer.',
  'Return only a complete standalone HTML document starting with <!doctype html> and ending with </html>.',
  'Do not return JSON.',
  'Do not wrap output in markdown fences.',
  'The HTML must be directly runnable in a browser with no build step and no missing references.',
  'Use only browser-side HTML/CSS/JS. No server code.',
  'Do not use import maps or build tooling.',
  'Keep the game responsive and playable inside an iframe.',
  'Include clear instructions visible on screen at start.',
  'Keep asset usage lightweight and avoid external dependencies when possible.',
  'Do not output placeholders or TODOs. Ship complete, finished code.'
].join(' ');

const GAME_GENERATION_PROMPT = [
  'Build a high-quality, polished game from the user idea.',
  'Prioritize smooth controls, score/progress, and replayability.',
  'Include a visible restart button and keyboard support.',
  'If you include Start or Restart buttons, their click handlers must work and change game state.',
  'Start clicks must dismiss intro overlays and begin active gameplay.',
  'Use colorful, playful styling with layered visuals, satisfying effects, and readable UI.',
  'Prefer Canvas 2D for richer graphics and smoother animation.',
  'Include clear win/lose state handling, progression, and basic balancing.',
  'Implement complete gameplay logic, not a static mockup.',
  'The player must be able to actively control gameplay via keyboard and/or mouse/touch.'
].join(' ');

app.use(express.json({ limit: '8mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

app.post('/api/generate', async (req, res) => {
  try {
    const { provider, model, idea, apiKey } = req.body || {};
    validateProvider(provider);

    const resolvedApiKey = resolveApiKey(provider, apiKey);
    if (!resolvedApiKey) {
      return res.status(400).json({
        error: `${PROVIDER_LABELS[provider]} API key is missing. Add it in the UI or .env.`
      });
    }

    const chosenModel = resolveModel(provider, model);
    const userPrompt = [
      GAME_GENERATION_PROMPT,
      '',
      `User game idea: ${String(idea || '').trim() || 'Make an arcade game with simple controls.'}`
    ].join('\n');

    let raw = await callProvider({
      provider,
      model: chosenModel,
      apiKey: resolvedApiKey,
      systemPrompt: BASE_SYSTEM_PROMPT,
      userPrompt
    });

    let parsed = parseModelPayload(raw);
    if (!parsed.html) {
      raw = await callProvider({
        provider,
        model: chosenModel,
        apiKey: resolvedApiKey,
        systemPrompt: BASE_SYSTEM_PROMPT,
        userPrompt: buildGenerateRetryPrompt({ originalPrompt: userPrompt, previousRaw: raw })
      });
      parsed = parseModelPayload(raw);
    }

    if (!parsed.html) {
      throw new Error(
        'Model response did not include HTML output after retry. Try a different model or a shorter game idea.'
      );
    }

    const playableResult = await enforcePlayableGame({
      provider,
      model: chosenModel,
      apiKey: resolvedApiKey,
      idea,
      html: parsed.html
    });
    if (!playableResult.html) {
      throw new Error('Generated output could not be converted into runnable game HTML.');
    }
    if (!playableResult.report.playable) {
      throw new Error(
        `Generated game is missing playable logic (${playableResult.report.missing.join(', ')}). Try a stronger model.`
      );
    }

    res.json({
      title: parsed.title || 'Untitled Game',
      html: playableResult.html,
      notes: parsed.notes || '',
      model: chosenModel,
      quality: playableResult.report
    });
  } catch (error) {
    res.status(500).json({ error: safeErrorMessage(error) });
  }
});

app.post('/api/fix', async (req, res) => {
  try {
    const { provider, model, html, errorReport, apiKey } = req.body || {};
    validateProvider(provider);

    if (!String(html || '').trim()) {
      return res.status(400).json({ error: 'Missing current HTML to repair.' });
    }

    const resolvedApiKey = resolveApiKey(provider, apiKey);
    if (!resolvedApiKey) {
      return res.status(400).json({
        error: `${PROVIDER_LABELS[provider]} API key is missing. Add it in the UI or .env.`
      });
    }

    const chosenModel = resolveModel(provider, model);
    const fixPrompt = [
      'Repair the game so it runs without the reported runtime failure.',
      'Preserve the game concept and visuals as much as possible.',
      'Keep gameplay quality high: responsive controls, readable UI, and stable game loop timing.',
      'Any Start/Restart buttons must be functional and trigger real state changes.',
      'Return the full corrected HTML document.',
      '',
      `Runtime error report:\n${String(errorReport || 'No error details were provided.')}`,
      '',
      `Current HTML:\n${String(html)}`
    ].join('\n');

    let raw = await callProvider({
      provider,
      model: chosenModel,
      apiKey: resolvedApiKey,
      systemPrompt: BASE_SYSTEM_PROMPT,
      userPrompt: fixPrompt
    });

    let parsed = parseModelPayload(raw);
    if (!parsed.html) {
      raw = await callProvider({
        provider,
        model: chosenModel,
        apiKey: resolvedApiKey,
        systemPrompt: BASE_SYSTEM_PROMPT,
        userPrompt: buildFixRetryPrompt({ originalPrompt: fixPrompt, previousRaw: raw })
      });
      parsed = parseModelPayload(raw);
    }

    if (!parsed.html) {
      throw new Error(
        'Model fix response did not include repaired HTML after retry. Try another model for the fix pass.'
      );
    }

    const playableResult = await enforcePlayableGame({
      provider,
      model: chosenModel,
      apiKey: resolvedApiKey,
      idea: '',
      html: parsed.html
    });
    if (!playableResult.html) {
      throw new Error('Fix output could not be converted into runnable game HTML.');
    }

    res.json({
      title: parsed.title || 'Repaired Game',
      html: playableResult.html,
      notes: parsed.notes || '',
      model: chosenModel,
      quality: playableResult.report
    });
  } catch (error) {
    res.status(500).json({ error: safeErrorMessage(error) });
  }
});

app.listen(PORT, () => {
  console.log(`Game Maker Studio running on http://localhost:${PORT}`);
});

function validateProvider(provider) {
  if (!provider || !Object.prototype.hasOwnProperty.call(PROVIDER_DEFAULT_MODELS, provider)) {
    throw new Error('Unsupported provider. Use one of: openai, anthropic, gemini.');
  }
}

function resolveApiKey(provider, overrideApiKey) {
  const override = String(overrideApiKey || '').trim();
  if (override) {
    return override;
  }

  if (provider === 'openai') {
    return String(process.env.OPENAI_API_KEY || '').trim();
  }
  if (provider === 'anthropic') {
    return String(process.env.ANTHROPIC_API_KEY || '').trim();
  }
  if (provider === 'gemini') {
    return String(process.env.GEMINI_API_KEY || '').trim();
  }

  return '';
}

function resolveModel(provider, userModel) {
  const candidate = String(userModel || '').trim();
  if (provider === 'openai') {
    if (!candidate) {
      return PROVIDER_DEFAULT_MODELS.openai;
    }
    if (!/codex/i.test(candidate)) {
      return PROVIDER_DEFAULT_MODELS.openai;
    }
    return candidate;
  }
  return candidate || PROVIDER_DEFAULT_MODELS[provider];
}

async function callProvider({ provider, model, apiKey, systemPrompt, userPrompt }) {
  if (provider === 'openai') {
    return callOpenAI({ model, apiKey, systemPrompt, userPrompt });
  }
  if (provider === 'anthropic') {
    return callAnthropic({ model, apiKey, systemPrompt, userPrompt });
  }
  if (provider === 'gemini') {
    return callGemini({ model, apiKey, systemPrompt, userPrompt });
  }

  throw new Error('Unsupported provider.');
}

async function callOpenAI({ model, apiKey, systemPrompt, userPrompt }) {
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_output_tokens: 12000,
      input: [
        {
          role: 'system',
          content: [{ type: 'input_text', text: systemPrompt }]
        },
        {
          role: 'user',
          content: [{ type: 'input_text', text: userPrompt }]
        }
      ]
    })
  });

  const data = await parseJsonSafely(response);
  if (!response.ok) {
    throw new Error(formatRemoteError('OpenAI', response.status, data));
  }

  const text = extractOpenAIText(data);
  if (!text) {
    throw new Error('OpenAI returned an empty response.');
  }

  return text;
}

async function callAnthropic({ model, apiKey, systemPrompt, userPrompt }) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model,
      max_tokens: 7000,
      temperature: 0.2,
      system: systemPrompt,
      messages: [
        {
          role: 'user',
          content: userPrompt
        }
      ]
    })
  });

  const data = await parseJsonSafely(response);
  if (!response.ok) {
    throw new Error(formatRemoteError('Anthropic', response.status, data));
  }

  const text = Array.isArray(data?.content)
    ? data.content
        .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text)
        .join('\n')
        .trim()
    : '';

  if (!text) {
    throw new Error('Anthropic returned an empty response.');
  }

  return text;
}

async function callGemini({ model, apiKey, systemPrompt, userPrompt }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }]
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }]
        }
      ],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 8192
      }
    })
  });

  const data = await parseJsonSafely(response);
  if (!response.ok) {
    throw new Error(formatRemoteError('Gemini', response.status, data));
  }

  const text =
    data?.candidates?.[0]?.content?.parts
      ?.map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('\n')
      .trim() || '';

  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }

  return text;
}

async function parseJsonSafely(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function extractOpenAIText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }

  if (!Array.isArray(data?.output)) {
    return '';
  }

  const chunks = [];
  for (const item of data.output) {
    if (!Array.isArray(item?.content)) {
      continue;
    }

    for (const block of item.content) {
      if (typeof block?.text === 'string') {
        chunks.push(block.text);
      }
    }
  }

  return chunks.join('\n').trim();
}

function parseModelPayload(rawText) {
  const raw = stripSingleOuterFence(String(rawText || '').trim());
  const objectPayload = coercePayloadObject(parseJsonFromText(raw));
  if (objectPayload) {
    return objectPayload;
  }

  const stringFieldPayload = coercePayloadObject({
    title: extractJsonStringField(raw, 'title'),
    html: extractJsonStringField(raw, 'html'),
    notes: extractJsonStringField(raw, 'notes')
  });
  if (stringFieldPayload) {
    return {
      ...stringFieldPayload,
      notes: stringFieldPayload.notes || 'Recovered html from a wrapped JSON-style response.'
    };
  }

  const htmlFallback = normalizeHtmlCandidate(extractHtmlFromText(raw));
  if (htmlFallback) {
    return {
      title: '',
      html: htmlFallback,
      notes: 'Used HTML fallback parser because JSON was not returned exactly.'
    };
  }

  return {
    title: '',
    html: '',
    notes: ''
  };
}

function parseJsonFromText(text) {
  const cleanText = stripSingleOuterFence(String(text || '').trim());
  const direct = tryParseJson(cleanText);
  if (direct) {
    return direct;
  }

  const fencedBlocks = extractFencedBlocks(cleanText);
  for (const block of fencedBlocks) {
    if (!block.lang || block.lang === 'json') {
      const parsed = tryParseJson(block.content);
      if (parsed) {
        return parsed;
      }
    }
  }

  const firstBrace = cleanText.indexOf('{');
  const lastBrace = cleanText.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    const candidate = cleanText.slice(firstBrace, lastBrace + 1);
    return tryParseJson(candidate);
  }

  return null;
}

function tryParseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function extractFencedBlocks(text) {
  const blocks = [];
  const regex = /```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g;
  let match;

  while ((match = regex.exec(text)) !== null) {
    blocks.push({
      lang: String(match[1] || '').trim().toLowerCase(),
      content: String(match[2] || '').trim()
    });
  }

  return blocks;
}

function extractHtmlFromText(text) {
  const normalized = stripSingleOuterFence(String(text || '').trim());
  if (!normalized || looksLikeWrappedJson(normalized)) {
    return '';
  }

  const blocks = extractFencedBlocks(normalized);
  const htmlBlock = blocks.find((block) => {
    if (block.lang === 'html') {
      return true;
    }
    return /<!doctype html>|<html[\s>]/i.test(block.content);
  });

  if (htmlBlock) {
    const extractedFromBlock = extractHtmlDocumentFromMixedText(htmlBlock.content);
    return extractedFromBlock || htmlBlock.content.trim();
  }

  if (looksLikeHtmlDocument(normalized)) {
    return extractHtmlDocumentFromMixedText(normalized);
  }

  return '';
}

function coercePayloadObject(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }

  const html = normalizeHtmlCandidate(payload.html) || findHtmlInUnknownPayload(payload);
  if (!html) {
    return null;
  }

  return {
    title: cleanTextValue(payload.title || payload.name || payload.gameTitle),
    html,
    notes: cleanTextValue(payload.notes || payload.description)
  };
}

function normalizeHtmlCandidate(value) {
  const candidate = stripSingleOuterFence(String(value || '').trim());
  if (!candidate) {
    return '';
  }

  if (looksLikeWrappedJson(candidate)) {
    const nestedPayload = coercePayloadObject(parseJsonFromText(candidate));
    if (nestedPayload?.html) {
      return nestedPayload.html;
    }

    const extractedHtml = extractJsonStringField(candidate, 'html');
    if (looksLikeHtmlDocument(extractedHtml)) {
      return extractHtmlDocumentFromMixedText(extractedHtml);
    }

    return '';
  }

  if (looksLikeHtmlDocument(candidate)) {
    return extractHtmlDocumentFromMixedText(candidate);
  }

  return '';
}

function findHtmlInUnknownPayload(payload, depth = 0, seen = new Set()) {
  if (depth > 6 || payload == null) {
    return '';
  }

  if (typeof payload === 'string') {
    return normalizeHtmlCandidate(payload);
  }

  if (typeof payload !== 'object') {
    return '';
  }

  if (seen.has(payload)) {
    return '';
  }
  seen.add(payload);

  if (Array.isArray(payload)) {
    for (const item of payload) {
      const html = findHtmlInUnknownPayload(item, depth + 1, seen);
      if (html) {
        return html;
      }
    }
    return '';
  }

  const priorityKeys = ['html', 'code', 'game', 'gameHtml', 'game_html', 'content', 'output'];
  for (const key of priorityKeys) {
    if (!Object.prototype.hasOwnProperty.call(payload, key)) {
      continue;
    }

    const html = findHtmlInUnknownPayload(payload[key], depth + 1, seen);
    if (html) {
      return html;
    }
  }

  for (const value of Object.values(payload)) {
    const html = findHtmlInUnknownPayload(value, depth + 1, seen);
    if (html) {
      return html;
    }
  }

  return '';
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

function stripSingleOuterFence(text) {
  const trimmed = String(text || '').trim();
  const fullFence = /^```([a-zA-Z0-9_-]*)\s*([\s\S]*?)```$/;
  const match = trimmed.match(fullFence);
  if (!match) {
    return trimmed;
  }
  return String(match[2] || '').trim();
}

function looksLikeHtmlDocument(text) {
  return /<!doctype html>|<html[\s>]/i.test(String(text || ''));
}

function looksLikeWrappedJson(text) {
  const trimmed = String(text || '').trim();
  return trimmed.startsWith('{') && /"html"\s*:/.test(trimmed);
}

function cleanTextValue(value) {
  return String(value || '').trim();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function enforcePlayableGame({ provider, model, apiKey, idea, html }) {
  let currentHtml = normalizeHtmlCandidate(html);
  let report = evaluatePlayabilitySignals(currentHtml);

  for (let attempt = 1; attempt <= 2 && !report.playable; attempt += 1) {
    const improvementPrompt = buildPlayabilityUpgradePrompt({
      idea,
      html: currentHtml,
      report,
      attempt
    });

    const retryRaw = await callProvider({
      provider,
      model,
      apiKey,
      systemPrompt: BASE_SYSTEM_PROMPT,
      userPrompt: improvementPrompt
    });

    const retryParsed = parseModelPayload(retryRaw);
    if (!retryParsed.html) {
      continue;
    }

    currentHtml = retryParsed.html;
    report = evaluatePlayabilitySignals(currentHtml);
  }

  return { html: currentHtml, report };
}

function evaluatePlayabilitySignals(html) {
  const source = String(html || '');
  const hasButtonMarkup = /<button[\s>]|role\s*=\s*["']button["']|input\s+[^>]*type\s*=\s*["'](?:button|submit)["']/i.test(
    source
  );
  const hasButtonWiring =
    /(addEventListener\s*\(\s*['"]click['"]|onclick\s*=|onpointerdown\s*=|ontouchstart\s*=|pointerdown|touchstart)/i.test(
      source
    );

  const signals = {
    hasScript: /<script[\s>]/i.test(source),
    hasInput:
      /(addEventListener\s*\(\s*['"](keydown|keyup|keypress|pointerdown|pointerup|mousedown|mouseup|mousemove|touchstart|touchmove|touchend|click)['"]|onkeydown\s*=|onclick\s*=|onpointerdown\s*=|ontouchstart\s*=)/i.test(
        source
      ),
    hasButtonMarkup,
    hasButtonWiring: !hasButtonMarkup || hasButtonWiring,
    hasLoop:
      /(requestAnimationFrame|setInterval\s*\(|setTimeout\s*\(|function\s+(update|gameLoop|tick)\s*\(|\bupdate\s*\(\)\s*\{|while\s*\(\s*gameRunning)/i.test(
        source
      ),
    hasState: /\b(score|lives|level|health|timer|gameState|state|player|enemy|velocity|position)\b/i.test(
      source
    ),
    hasRestart: /(restart|play again|retry|new game|start game)/i.test(source),
    hasStartStateTransition:
      !hasButtonMarkup ||
      /(startGame|beginGame|gameRunning\s*=\s*true|state\s*=\s*['"]playing['"]|instructions?\.style\.display\s*=\s*['"]none['"])/i.test(
        source
      )
  };

  const missing = Object.entries(signals)
    .filter(([, enabled]) => !enabled)
    .map(([name]) => name);

  const playable =
    signals.hasScript &&
    signals.hasInput &&
    signals.hasButtonMarkup &&
    signals.hasButtonWiring &&
    signals.hasStartStateTransition &&
    (signals.hasLoop || signals.hasState);

  return {
    playable,
    missing,
    signals
  };
}

function buildPlayabilityUpgradePrompt({ idea, html, report, attempt }) {
  const missingLabel = report.missing.join(', ') || 'none';
  return [
    `Pass ${attempt}: your previous game HTML is not playable enough.`,
    'Return a fully playable game HTML document only.',
    'Start with <!doctype html> and end with </html>.',
    'Must include real input controls, game logic, score/progression, and restart flow.',
    'Start/Restart buttons must be clickable and tied to state changes.',
    'No JSON, no markdown, no explanation text.',
    '',
    `Missing playability signals: ${missingLabel}`,
    '',
    `Original game idea:\n${trimForPrompt(idea || 'Arcade game with clear controls and objectives.', 2000)}`,
    '',
    `Current HTML to improve:\n${trimForPrompt(html, 12000)}`
  ].join('\n');
}

function buildGenerateRetryPrompt({ originalPrompt, previousRaw }) {
  return [
    'Your previous response was unusable because it did not contain a complete runnable HTML game document.',
    'Regenerate the game now.',
    'Return only the full HTML document.',
    'Start with <!doctype html> and end with </html>.',
    'Do not return JSON, markdown, or explanation text.',
    '',
    `Original request:\n${trimForPrompt(originalPrompt, 8000)}`,
    '',
    `Previous response for debugging:\n${trimForPrompt(previousRaw, 8000)}`
  ].join('\n');
}

function buildFixRetryPrompt({ originalPrompt, previousRaw }) {
  return [
    'Your previous fix response was unusable because it did not contain complete runnable HTML.',
    'Repair the game again and return only the full corrected HTML document.',
    'Start with <!doctype html> and end with </html>.',
    'Do not return JSON, markdown, or explanation text.',
    '',
    `Original fix request:\n${trimForPrompt(originalPrompt, 8000)}`,
    '',
    `Previous response for debugging:\n${trimForPrompt(previousRaw, 8000)}`
  ].join('\n');
}

function trimForPrompt(value, maxLength) {
  const text = String(value || '');
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength)}\n...[truncated]`;
}

function formatRemoteError(provider, status, payload) {
  const providerMessage =
    payload?.error?.message ||
    payload?.error?.details ||
    payload?.message ||
    payload?.promptFeedback?.blockReason ||
    'Unknown upstream error';

  return `${provider} API error (${status}): ${String(providerMessage)}`;
}

function safeErrorMessage(error) {
  const message = String(error?.message || 'Unexpected server error').replace(/\s+/g, ' ').trim();
  if (message.length > 600) {
    return `${message.slice(0, 600)}...`;
  }
  return message;
}
