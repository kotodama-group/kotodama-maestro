import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CodexEngine } from '../dist/engines/codex/driver.js';
import { formatEngineError, historyResumeError } from '../dist/engines/diagnostics.js';
import { finalizedCard, modelTailElements } from '../dist/channels/feishu/cards/stream/index.js';
import { reasoningPanelForState } from '../dist/channels/feishu/cards/stream/reasoning-panel.js';
import { syncProcessSlot } from '../dist/channels/feishu/bridge/reply/process-slot.js';
import { modelHandlers } from '../dist/channels/feishu/commands/handlers/model.js';
import { sessionsHandlers } from '../dist/channels/feishu/commands/handlers/sessions.js';
import { dirBrowserCard } from '../dist/channels/feishu/cards/picker/sessions.js';
import { readAction } from '../dist/channels/feishu/cards/design/actions.js';
import { OutboundBridge } from '../dist/channels/feishu/bridge/outbound.js';
import { statusText, viewOf } from '../dist/channels/feishu/bridge/reply/render.js';
import { createReplies, KEY, settle, elementOf, assertCardIsLegal, extractText, actionValues } from './stream/harness.mjs';

const missing = { message: 'Internal error', data: { details: 'This chat uses model provider “deepseek”, which is no longer configured. Restore this provider’s configuration to continue.' } };
const scope = { sessionId: 'codex:old', conversationKey: KEY };

test('Codex resume errors survive both ACP wrapping and external history wrapping', () => {
  for (const error of [missing, historyResumeError(missing),
    { message: 'Internal error', data: { type: 'modelProviderNotConfigured', modelProvider: 'deepseek' } }]) {
    const text = formatEngineError(error, { engine: 'codex' });
    assert.match(text, /DeepSeek/i);
    assert.match(text, /配置/);
    assert.match(text, /上下文/);
    assert.doesNotMatch(text, /Internal error|点击.*重试/);
  }
});

test('an unrelated internal error is actionable without leaking details or diagnosing a missing provider', () => {
  const text = formatEngineError({ message: 'Internal error', data: { details: 'sensitive value' } }, { engine: 'codex' });
  assert.match(text, /自检/);
  assert.doesNotMatch(text, /sensitive|服务商|Internal error/);
});

test('wrapped provider errors distinguish quota, throttling, model, auth, context and network without echoing details', () => {
  for (const [code, guidance] of [
    ['insufficient_quota 429', /额度不足/], ['429', /请求限流/], ['model_not_found', /模型配置不可用/],
    ['invalid_api_key', /登录|密钥|API Key/], ['context_length_exceeded', /上下文窗口/], ['ETIMEDOUT', /网络连接超时/],
  ]) {
    const text = formatEngineError({ message: 'Internal error', data: { details: code + ' private-value' } }, { engine: 'codex' });
    assert.match(text, guidance);
    assert.doesNotMatch(text, /private-value|Internal error/);
  }
});

test('failed resume offers confirmed session creation without replay or stale usage', async () => {
  const card = finalizedCard({ ...scope, outcome: 'error', errorText: formatEngineError(missing, { engine: 'codex' }),
    recovery: { ...scope, errorCode: 'modelProviderNotConfigured', prompt: 'private-input' }, tail: modelTailElements({ model: 'deepseek-flash', meta: '上下文 17%' }) });
  assertCardIsLegal(card);
  const json = JSON.stringify(card);
  assert.doesNotMatch(json, /retry_button|private-input|17%/);
  assert.match(json, /恢复方法/);
  assert.match(json, /"confirm"/);
  const action = actionValues(card).map(readAction).find(a => a.action === 'session');
  assert.equal(action.sid, scope.sessionId);
  const result = await sessionsHandlers.onSessionAction.call({ boundSession: () => 'codex:other' }, action, KEY, {});
  assert.match(extractText(result), /切换|已变更/);
});

test('turn failure reaches the delivered card, and recovery respects an in-flight turn', async () => {
  const { replies, cardkit } = createReplies();
  const bridge = new OutboundBridge({ replies, router: { conversationFor: () => KEY }, log: { warn() {}, debug() {} } });
  replies.ensure(scope);
  await settle();
  const error = { code: 'modelProviderNotConfigured', message: formatEngineError(missing, { engine: 'codex' }) };
  await bridge.onSessionEvent({ id: scope.sessionId }, { type: 'turn/end', data: { reason: { kind: 'error', error } } });
  await settle();
  const card = cardkit.cardFor();
  assert.match(JSON.stringify(card), /新建会话/);
  assert.doesNotMatch(JSON.stringify(card), /retry_button/);
  const action = actionValues(card).map(readAction).find(a => a.action === 'session');
  let busy = true;
  const created = [];
  const handler = {
    ...sessionsHandlers, state: {}, activeEngineFor: () => 'codex', boundSession: () => scope.sessionId,
    replies: { isActive: () => busy }, scopeFor: () => scope, archivedFilter: () => ({}),
    harness: { listSessions: async () => [{ ...scope, cwd: '/demo' }], listWorkspaces: async () => [], invalidateTitles() {} },
    router: { isSessionGroup: () => false, createSession: async (key, opts) => {
      created.push(opts);
      return { sessionId: 'codex:new' };
    } },
  };
  const run = () => handler.onSessionAction(action, KEY, {});
  assert.match(extractText(await run()), /正在处理/);
  assert.equal(created.length, 0);
  busy = false;
  assert.match(extractText(await run()), /已保留/);
  assert.deepEqual(created, [{ engine: 'codex', cwd: '/demo', workspaceId: undefined }]);
});

test('unsupported pending choice cannot override the model reported by the live adapter', async () => {
  const engine = new CodexEngine();
  engine.discoveredModels = [{ id: 'actual' }];
  const record = { pendingModel: 'removed', model: 'removed', liveModel: 'actual' };
  await engine.applyLiveModelConfig({}, record, 'sid');
  assert.equal(engine.resolveSessionModelSummary(record).modelId, 'actual');
});

test('configured default wins over the first model and reacts to config edits', t => {
  const home = mkdtempSync(join(tmpdir(), 'maestro-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const engine = new CodexEngine({ env: { CODEX_HOME: home, HOME: home } });
  engine.discoveredModels = [{ id: 'first' }, { id: 'chosen' }];
  writeFileSync(join(home, 'config.toml'), 'model = "chosen" # configured\n[other]\nmodel = "wrong"\n');
  assert.equal(engine.defaultModelSelection().model, 'chosen');
  assert.equal(engine.resolveSessionModelSummary({ model: 'default' }).modelId, 'chosen');
  writeFileSync(join(home, 'config.toml'), "profile = 'work'\n[profiles.work]\nmodel = 'custom'\n");
  assert.equal(engine.defaultModelSelection().model, 'custom');
  assert.equal(engine.resolveSessionModelSummary({ model: 'old', liveModel: 'old' }).modelId, 'old');
  writeFileSync(join(home, 'config.toml'), '[other]\nmodel = "wrong"\n');
  assert.equal(engine.resolveSessionModelSummary({}).modelId, 'default');
});

test('the model picker labels recommendations separately from the configured or unknown model', async () => {
  for (const model of ['default', 'chosen']) {
    const handler = {
      ...modelHandlers, boundSession: () => scope.sessionId, scopeFor: () => scope,
      harness: {
        sessionModel: async () => ({ model: 'default' }),
        modelCatalog: async () => ({
          models: [{ id: 'first', name: 'First' }, { id: 'chosen', name: 'Chosen' }],
          default: { model }, recommendedModel: 'first',
        }),
      },
      vendorIconFor: () => undefined,
    };
    const text = extractText(await handler.viewModel(KEY));
    assert.match(text.split('点击直接切换模型')[0], model === 'default' ? /模型待确认/ : /Chosen/);
  }
});

test('adapter confirmation outranks a persisted selection, including a model without a catalog', () => {
  const engine = new CodexEngine();
  const record = { model: 'old', liveModel: 'stale' };
  engine.ingestConfigOptions([{ id: 'model', currentValue: 'actual' }], record);
  assert.equal(engine.resolveSessionModelSummary(record).modelId, 'actual');
});

test('a slow vendor icon cannot delay the model name or replace a newer badge', async () => {
  const { replies, cardkit } = createReplies();
  const state = replies.ensure(scope);
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  let model = 'gpt-5.4';
  const bridge = new OutboundBridge({
    replies, models: async () => ({ model, reasoningEffort: 'high' }),
    icons: { keyFor: () => model === 'gpt-5.4' ? slow : Promise.resolve('img_current') },
  });
  const lookup = bridge.noteModel(KEY, scope.sessionId);
  await settle();
  try {
    assert.equal(state.model?.model, 'gpt-5.4');
    model = 'deepseek-flash';
    await bridge.noteModel(KEY, scope.sessionId);
    await settle();
  } finally {
    release('img_late');
    await lookup;
    replies.appendText(KEY, 'OK');
    replies.finalize(KEY, { reason: 'completed' });
    await state.finishPromise;
  }
  const card = JSON.stringify(cardkit.cardFor());
  assert.match(card, /deepseek-flash/);
  assert.match(card, /img_current/);
  assert.doesNotMatch(card, /img_late/);
});

test('a same-turn model refresh wins even when the earlier icon resolves last', async () => {
  const { replies } = createReplies();
  const live = replies.ensure(scope);
  let release;
  const early = replies.trackModel(KEY, new Promise(resolve => { release = resolve; }));
  await replies.trackModel(KEY, { model: 'confirmed' });
  release({ model: 'old' });
  await early;
  assert.equal(live.model.model, 'confirmed');
  replies.retire(KEY);
  await settle();
});

test('a late model lookup cannot cross a session switch or overwrite a newer handshake', async () => {
  const { replies } = createReplies();
  let release;
  replies.ensure(scope);
  const pending = replies.trackModel(KEY, new Promise(resolve => { release = resolve; }));
  replies.retire(KEY);
  const current = replies.ensure({ ...scope, sessionId: 'codex:next' });
  await replies.trackModel(KEY, { model: 'actual' });
  release({ model: 'stale' });
  await pending;
  assert.equal(current.model?.model, 'actual');
  replies.retire(KEY);
  const next = replies.ensure({ ...scope, sessionId: 'codex:last' });
  assert.equal(next.model?.model, undefined);
  replies.retire(KEY);
  await settle();
});

const panelText = element => extractText({ body: { elements: [element] } });

test('a direct reply has a collapsed process panel with a pin and an explicit empty tool state', () => {
  for (const flags of [{}, { showPanel: false }, { cotDelivered: true }, { thinkingWindow: '> 想' }]) {
    const card = finalizedCard({ ...scope, ...flags, outcome: 'success', answer: 'hello', elapsedMs: 8100 });
    assertCardIsLegal(card);
    const header = elementOf(card, 'process_slot');
    assert.ok(header);
    assert.match(JSON.stringify(header), /pin_outlined/);
    assert.match(JSON.stringify(header), /8 秒/);
    const panel = elementOf(card, 'process');
    assert.equal(panel?.tag, 'collapsible_panel');
    assert.equal(panel.expanded, false);
    assert.match(panelText(panel), /无工具调用/);
  }
});

test('first tool replaces only the empty state, preserving the client-owned expansion', () => {
  const state = { ...scope, elapsedMs: 2000, pushed: {}, panelState: 'absent' };
  const sync = () => {
    const actions = [];
    syncProcessSlot(actions, state, { element: reasoningPanelForState(state), target: 'progress' });
    return actions;
  };
  assert.equal(sync()[0]?.action, 'add_elements');
  state.elapsedMs += 1000;
  assert.equal(sync()[0]?.params?.element_id, 'process');
  state.tools = [{ name: 'bash', args: { command: 'ls' }, status: 'running' }];
  const changes = sync();
  assert.doesNotMatch(JSON.stringify(changes), /"element_id":"process_slot"/);
  assert.doesNotMatch(panelText(reasoningPanelForState(state)), /无工具调用/);
  state.elapsedMs += 4000;
  assert.doesNotMatch(JSON.stringify(sync()), /"expanded"/);
});

test('the process drawer separates setup and wait time, and stops the wait at the first output or tool', () => {
  for (const [phase, label] of [['creating', '新建会话'], ['restoring', '恢复会话'], ['preparing', '准备会话']]) {
    const state = { ...scope, running: false, setupPhase: phase, tools: [], interactions: [], answer: 'OK',
      latency: { setupAt: 1000, adapterReadyAt: 6390, firstOutputAt: 35412, turnEndedAt: 49000 } };
    const render = () => panelText(reasoningPanelForState(viewOf(state)));
    assert.ok(render().includes(label));
    assert.match(render(), /5 秒/);
    assert.match(render(), /等待模型响应.*29 秒/);
    state.latency.firstToolAt = 9390;
    state.tools = [{ name: 'read', status: 'done' }];
    assert.match(render(), /等待模型响应.*3 秒/);
    assert.doesNotMatch(render(), /无工具调用/);
    delete state.latency.adapterReadyAt;
    assert.doesNotMatch(render(), /等待模型响应/);
  }
});

test('the same open process panel updates from session creation to reply without a tool', async () => {
  const { replies, cardkit } = createReplies();
  const state = replies.ensure(scope);
  const bridge = new OutboundBridge({ replies, router: { conversationFor: () => KEY }, log: { warn() {}, debug() {} } });
  const phase = name => bridge.onSessionEvent({ id: scope.sessionId }, { type: 'turn/phase', data: { phase: name } });
  await phase('creating');
  await settle();
  const panel = () => elementOf(cardkit.cardFor(), 'process');
  assert.equal(panel()?.expanded, false);
  assert.match(panelText(panel()), /正在新建会话/);
  panel().expanded = true;
  await phase('waiting');
  await settle();
  assert.match(panelText(panel()), /新建会话.*\n.*正在等待模型响应/);
  replies.appendText(KEY, 'OK');
  replies.finalize(KEY, { reason: 'completed' });
  await state.finishPromise;
  await settle();
  assert.equal(panel().expanded, true);
  assert.match(panelText(panel()), /无工具调用/);
  assert.match(panelText(panel()), /等待模型响应/);
  assert.doesNotMatch(panelText(panel()), /正在/);
});

test('reported effort belongs to each session and cannot bleed through the model catalog', () => {
  const engine = new CodexEngine();
  engine.discoveredModels = [{ id: 'same', reasoning: { defaultEffort: 'medium' } }];
  const one = { liveModel: 'same' }, two = { liveModel: 'same' };
  engine.ingestConfigOptions([{ id: 'reasoning_effort', currentValue: 'high', options: [{ value: 'high' }] }], one);
  engine.ingestConfigOptions([{ id: 'reasoning_effort', currentValue: 'low' }], two);
  assert.equal(engine.resolveSessionModelSummary(one).reasoningEffort, 'high');
  assert.equal(engine.resolveSessionModelSummary(two).reasoningEffort, 'low');
  assert.equal(one.reasoningEffort, undefined, 'reporting must not change the user selection');
});

test('an adapter without effort metadata does not inherit another session’s expensive default', () => {
  const engine = new CodexEngine();
  engine.ingestConfigOptions([{ id: 'reasoning_effort', currentValue: 'xhigh', options: [{ value: 'high' }, { value: 'xhigh' }] }], {});
  const next = {};
  engine.ingestConfigOptions(undefined, next);
  engine.settleNewSessionDefaults(next);
  assert.equal(next.reasoningEffort, undefined);
});

test('model-only confirmation preserves configured effort for the matching model', t => {
  const home = mkdtempSync(join(tmpdir(), 'maestro-effort-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'config.toml'), 'model = "chosen"\nmodel_reasoning_effort = "high"\n');
  const engine = new CodexEngine({ env: { CODEX_HOME: home, HOME: home } });
  engine.discoveredModels = ['chosen', 'other'].map(id => ({ id, reasoning: { defaultEffort: 'medium' } }));
  const record = {};
  engine.ingestConfigOptions([{ id: 'model', currentValue: 'chosen' }], record);
  assert.equal(engine.resolveSessionModelSummary(record).reasoningEffort, 'high');
  assert.equal(engine.resolveSessionModelSummary({ liveModel: 'other' }).reasoningEffort, 'medium');
  engine.ingestConfigOptions([{ id: 'reasoning_effort', currentValue: 'low' }], record);
  assert.equal(engine.resolveSessionModelSummary(record).reasoningEffort, 'low');
});

test('idle warnings count from real activity and stay out of approval waits', () => {
  const state = { running: true, startedAt: Date.now() - 140000, lastProgressAt: Date.now() - 66000, phase: 'waiting' };
  assert.match(statusText(state), /1 分 6 秒.*进展|66 秒.*进展/);
  assert.doesNotMatch(statusText({ ...state, lastProgressAt: Date.now() }), /未收到|问题较复杂/);
  assert.doesNotMatch(statusText({ ...state, interactions: [{ status: 'waiting' }] }), /未收到|异常/);
  assert.match(statusText({ ...state, clientType: 'mobile', lastProgressAt: state.startedAt }), /异常/);
});

test('directory preview preserves underscores and separates preview from selection on both layouts', () => {
  for (const clientType of ['mobile', 'pc']) {
    const inspection = { name: 'my_project', path: '/tmp/my_project', accessible: true, writable: true, canSelectAsWorkspace: true,
      keyFiles: ['README.md'], subdirectories: [], files: ['README.md'], totalSubdirs: 0, totalFiles: 1 };
    const card = dirBrowserCard({ inspection, scope: { ...scope, clientType } });
    assertCardIsLegal(card);
    const text = extractText(card);
    assert.match(text, /目录预览/);
    assert.ok(text.includes('`/tmp/my_project`'));
    assert.ok(JSON.stringify(card.body).includes('`/tmp/my_project`'), 'no Markdown escapes inside inline code');
    assert.doesNotMatch(text, /当前目录：/);
    assert.ok(actionValues(card).some(value => value.p === inspection.path));
  }
});
