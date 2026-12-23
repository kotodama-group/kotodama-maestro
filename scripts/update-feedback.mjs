// Run against a real, git-less installation. Only the Feishu channel and release server are local fixtures.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ReloadSupervisor } from '../dist/gateway/supervisor.js';

const root = mkdtempSync(join(tmpdir(), 'maestro-feedback-'));
after(() => rmSync(root, { recursive: true, force: true }));
const app = join(root, 'app');
assert.ok(new ReloadSupervisor().saveSnapshot(app));
const local = { version: '1.0.0', commit: '123abcd', sha256: 'a'.repeat(64) };
writeFileSync(join(app, '.release-meta.json'), JSON.stringify(local));
const { GatewayServer } = await import(pathToFileURL(join(app, 'dist/gateway/server.js')));
const { savePendingUpdateCard, peekPendingUpdateCard } = await import(pathToFileURL(join(app, 'dist/gateway/updater.js')));

function gateway(stateDir, extra = {}) {
  mkdirSync(stateDir, { recursive: true });
  const initialConfig = { boundOwnerOpenId: 'ou_test', autoUpdate: true, ...extra };
  const configPath = join(stateDir, 'gateway-config.json');
  writeFileSync(configPath, JSON.stringify(initialConfig));
  const server = new GatewayServer({ stateDir, configPath, initialConfig });
  const messages = new Map();
  server.ctx = { connection: { channel: {
    async send(_target, { card }) {
      const messageId = 'om_' + messages.size;
      messages.set(messageId, JSON.stringify(card));
      return { messageId };
    },
    async updateCard(id, card) { messages.set(id, JSON.stringify(card)); },
  } } };
  return { server, messages };
}

for (const [label, fromBuildId, toBuildId, expected] of [
  ['rollback', '1.0.0+123abcd', '2.0.0+abc4567', /回滚/],
  ['unexpected build', '0.9.0', '2.0.0+abc4567', /未生效|不一致/],
  ['activated', '0.9.0', '1.0.0+123abcd', /已成功更新/],
]) {
  test('post-boot notification reflects the running build: ' + label, async () => {
    const state = mkdtempSync(join(root, 'boot-'));
    const { server, messages } = gateway(state);
    await savePendingUpdateCard(state, { fromBuildId, toBuildId, chatId: 'ou_test', messageId: 'om_original', autoTriggered: true });
    await server.runPostBootHooks();
    const card = messages.get('om_original');
    assert.match(card, expected);
    assert.match(card, /1\.0\.0\+123abcd/);
    if (label !== 'activated') {
      assert.match(card, /2\.0\.0\+abc4567/);
      assert.doesNotMatch(card, /已成功更新|已为您自动更新|当前已是最新/);
    }
    assert.equal(await peekPendingUpdateCard(state), null);
  });
}

test('a republished build must match its package and can fall back to a new message', async () => {
  const state = mkdtempSync(join(root, 'repack-'));
  const { server, messages } = gateway(state);
  server.ctx.connection.channel.updateCard = async () => { throw new Error('message expired'); };
  const build = '1.0.0+123abcd';
  await savePendingUpdateCard(state, {
    fromBuildId: build, toBuildId: build, toSha256: 'b'.repeat(64), chatId: 'ou_test', messageId: 'om_expired',
  });
  await server.runPostBootHooks();
  assert.equal(messages.size, 1);
  assert.match(messages.get('om_0'), /未生效|不一致/);
  assert.doesNotMatch(messages.get('om_0'), /已成功更新/);
  assert.equal(await peekPendingUpdateCard(state), null);
});

test('success waits for the package startup confirmation', async (t) => {
  const state = mkdtempSync(join(root, 'stability-'));
  const { server, messages } = gateway(state);
  const journal = app + '.update-pending.json';
  writeFileSync(journal, JSON.stringify({
    id: 'a'.repeat(36), ownerPid: process.pid, fromBuildId: '0.9.0', fromSha256: '', toSha256: local.sha256,
  }));
  t.after(() => rmSync(journal, { force: true }));
  await savePendingUpdateCard(state, {
    fromBuildId: '0.9.0', toBuildId: '1.0.0+123abcd', toSha256: local.sha256, chatId: 'ou_test',
  });
  const boot = server.runPostBootHooks();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const early = messages.size;
  rmSync(journal, { force: true });
  await boot;
  assert.equal(early, 0);
  assert.match(messages.get('om_0'), /已成功更新/);
});

test('a failed download ends the original card and leaves the next idle check eligible', async (t) => {
  const state = join(root, 'download');
  const manifest = { version: '2.0.0', commit: 'abc4567', tarball: 'app.tar.gz',
    sha256: createHash('sha256').update('intact').digest('hex') };
  let downloads = 0;
  const http = createServer((req, res) => {
    if (req.url.startsWith('/latest.json?')) return res.end(JSON.stringify(manifest));
    downloads++;
    res.end('corrupt');
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(() => http.close());
  const cfg = { releaseBaseUrl: 'http://127.0.0.1:' + http.address().port };
  const { server, messages } = gateway(state, cfg);
  const at = (minute) => ({ now: new Date(2026, 9, 23, 11, minute) });
  await assert.rejects(server.checkAndHandleUpdate(at(0)), /SHA-256/);
  const card = messages.get('om_0');
  assert.match(card, /校验失败/);
  assert.match(card, /1\.0\.0\+123abcd/);
  assert.match(card, /重试|立即更新/);
  assert.doesNotMatch(card, /正在下载|正在平滑|已成功更新|当前已是最新/);
  assert.equal(messages.size, 1);
  assert.equal((await server.updateState.load()).lastDailyUpdateCheckDate, '');
  const restarted = new GatewayServer({ stateDir: state, configPath: server.configPath, initialConfig: server.config });
  restarted.ctx = server.ctx;
  await assert.rejects(restarted.checkAndHandleUpdate(at(5)), /SHA-256/);
  assert.equal(downloads, 2);
  assert.equal(messages.size, 1, 'retries do not spam the owner');
  Object.assign(manifest, local);
  assert.equal((await restarted.checkAndHandleUpdate(at(10))).hasUpdate, false);
  assert.equal((await restarted.checkAndHandleUpdate(at(15))).skipped, 'already_checked_today');
});

test('the hot reload supervisor rejects a silent exit even when its status is zero', async () => {
  const rootDir = mkdtempSync(join(root, 'silent-'));
  mkdirSync(join(rootDir, 'bin'));
  writeFileSync(join(rootDir, 'index.js'), '');
  writeFileSync(join(rootDir, 'bin/gateway.js'), 'process.exit(0)');
  const errors = [];
  const supervisor = new ReloadSupervisor({ rootDir, log: {
    info() {}, warn() {}, error(_message, detail) { errors.push(detail.error); },
  } });
  let swaps = 0;
  supervisor.gracefulReplaceWorker = async () => { swaps++; };
  await supervisor.verifyAndReload();
  assert.equal(swaps, 0);
  assert.match(errors.join(' '), /未收到完成标记/);
  writeFileSync(join(rootDir, 'index.js'), '// fixed');
  writeFileSync(join(rootDir, 'bin/gateway.js'), "console.log('[HMR-VERIFY] OK')");
  await supervisor.verifyAndReload();
  assert.equal(swaps, 1);
});

test('full verification reaches the end with closed stdin and rejects a late broken module', () => {
  const verify = () => spawnSync(process.execPath, [join(app, 'bin/gateway.js'), '--verify'], {
    cwd: app, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 20000,
    env: { ...process.env, KOTODAMA_MAESTRO_STATE_DIR: join(root, 'verify'), FEISHU_VERIFY_LIGHT: '0' },
  });
  const good = verify();
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /^\[HMR-VERIFY\] OK$/m);
  writeFileSync(join(app, 'src', 'late.js'), 'throw new Error("late module failed")');
  const bad = verify();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /late module failed/);
});
