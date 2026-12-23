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
import { statusText } from '../dist/channels/feishu/bridge/reply/render.js';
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

test('a direct reply keeps a compact pin row without an empty expander, also when native details are enabled', () => {
  for (const flags of [{}, { showPanel: false }, { cotDelivered: true }, { thinkingWindow: '> 想' }]) {
    const card = finalizedCard({ ...scope, ...flags, outcome: 'success', answer: 'hello', elapsedMs: 8100 });
    assertCardIsLegal(card);
    const header = elementOf(card, 'process_slot');
    assert.ok(header);
    assert.match(JSON.stringify(header), /pin_outlined/);
    assert.match(JSON.stringify(header), /8 秒/);
    assert.doesNotMatch(JSON.stringify(header), /collapsible_panel/);
  }
});

test('first tool replaces the compact row in place and later ticks preserve the open fold', () => {
  const state = { ...scope, elapsedMs: 2000, pushed: {}, panelState: 'absent' };
  const sync = () => {
    const actions = [];
    syncProcessSlot(actions, state, { element: reasoningPanelForState(state), target: 'progress' });
    return actions;
  };
  assert.equal(sync()[0]?.action, 'add_elements');
  state.elapsedMs += 1000;
  assert.equal(sync()[0]?.params?.element_id, 'process_summary');
  state.tools = [{ name: 'bash', args: { command: 'ls' }, status: 'running' }];
  assert.equal(sync()[0]?.params?.element_id, 'process_slot');
  state.elapsedMs += 4000;
  assert.doesNotMatch(JSON.stringify(sync()), /"expanded"/);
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
