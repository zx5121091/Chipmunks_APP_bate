// Test managed-preview boundaries without starting Expo or importing private config.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test: integration } = require('node:test');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const client = path.resolve(__dirname, '../client');
const root = path.dirname(client);
let passed = 0;
const test = (name, run) => { run(); passed++; console.log(`PASS ${name}`); };

function config(session, runtime = {}) {
  const connect = () => ({ middleware: [], use(fn) { this.middleware.push(fn); return this; } });
  const context = {
    __dirname: client, module: { exports: {} }, process: {
      env: session ? { CHIPMUNKS_WEB_PREVIEW_SESSION: session, CHIPMUNKS_WEB_PREVIEW_PROJECT: 'test-project' } : {}, stdout: { write() {} },
      ...runtime,
    },
    require(name) {
      if (name === 'expo/metro-config') return { getDefaultConfig: () => ({
        resolver: { assetExts: ['png', 'wasm'], blockList: [] },
        watchFolders: [path.join(root, 'node_modules'), client, path.join(root, 'server')], server: {},
      }) };
      if (name === 'uniwind/metro') return { withUniwindConfig: (value) => value };
      if (name === 'connect') return connect;
      if (name === 'http-proxy-middleware') return { createProxyMiddleware: () => (req, res, next) => next() };
      if (name === 'node:path') return path;
      throw new Error(`Unexpected config dependency: ${name}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(client, 'metro.config.js'), 'utf8'), context);
  return context.module.exports;
}
const ordinary = config();
const managed = config('fixture-session');
const blocked = (value, file) => value.resolver.blockList.some((rule) => rule.test(file));

test('only the Windows Android Expo updates manifest uses a single Metro worker', () => {
  const runtime = {
    platform: 'win32',
    env: { EXPO_NO_METRO_WORKSPACE_ROOT: '1' },
    argv: ['node', path.join(client, 'utils', 'build', 'createUpdatesResources.js'), 'android'],
  };
  assert.equal(config(null, runtime).maxWorkers, 1);
  assert.equal(config(null, { ...runtime, platform: 'linux' }).maxWorkers, ordinary.maxWorkers);
  assert.equal(config(null, { ...runtime, argv: ['node', 'cli.js', 'export:embed'] }).maxWorkers, ordinary.maxWorkers);
  assert.equal(config(null, { ...runtime, argv: ['node', runtime.argv[1], 'ios'] }).maxWorkers, ordinary.maxWorkers);
  assert.equal(config(null, { ...runtime, env: {} }).maxWorkers, ordinary.maxWorkers);
});

test('ordinary builds retain server workspace and native source visibility', () => {
  assert(ordinary.watchFolders.includes(path.join(root, 'server')));
  assert(!blocked(ordinary, path.join(client, 'android/app/src/main/Main.kt')));
});
test('managed preview excludes unused server and native project crawl', () => {
  assert(!managed.watchFolders.includes(path.join(root, 'server')));
  assert(blocked(managed, path.join(root, 'server/src/index.ts')));
  assert(blocked(managed, path.join(client, 'android/app/src/main/Main.kt')));
  assert(blocked(managed, path.join(client, 'ios/project.pbxproj')));
});
test('managed preview keeps app source and hoisted JavaScript dependencies', () => {
  assert(!blocked(managed, path.join(client, 'screens/home/index.tsx')));
  assert(!blocked(managed, path.join(root, 'node_modules/react/index.js')));
  assert(managed.watchFolders.includes(path.join(root, 'node_modules')));
});
test('generated directories are excluded for both path separator styles', () => {
  for (const value of [ordinary, managed]) {
    for (const folder of ['output', 'logs', 'dist', 'scripts/.sync-build-temp', 'scripts/dist']) {
      const file = path.join(root, folder, 'generated-file');
      assert(blocked(value, file));
      assert(blocked(value, file.replace(/\\/g, '/')));
      assert(blocked(value, file.replace(/\//g, '\\')));
    }
  }
});
test('preview session header is scoped to managed development middleware', () => {
  for (const [value, expected] of [[ordinary, undefined], [managed, 'fixture-session']]) {
    const middleware = value.server.enhanceMiddleware(() => {}, {});
    const headers = {}; let continued = false; let body;
    middleware.middleware[0]({ method: 'GET', url: '/_chipmunks/preview', headers: {} }, {
      setHeader: (key, text) => { headers[key] = text; }, end: (value) => { body = value; },
    }, () => { continued = true; });
    assert.equal(headers['X-Chipmunks-Preview-Session'], expected);
    assert.equal(headers['X-Chipmunks-Preview-Project'], expected ? 'test-project' : undefined);
    assert.equal(continued, !expected);
    if (expected) assert.match(body, /<html>/);
  }
});
test('existing wasm support is retained without duplicate entries', () => {
  assert.equal(managed.resolver.assetExts.filter((value) => value === 'wasm').length, 1);
});
console.log(`Web preview config tests: ${passed} passed.`);

integration('preview sends its credential only to ERP reads from the preview origin', { timeout: 20000 }, async (t) => {
  let upstreamCalls = 0;
  const upstream = http.createServer((request, response) => {
    upstreamCalls++;
    request.resume();
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ key: request.headers['x-backend-access-key'], account: request.headers['x-erp-account-key'] }));
  });
  t.after(() => upstream.close());
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const child = spawn(process.execPath, [path.join(__dirname, 'local-backend-proxy.mjs'),
    '--target', `http://127.0.0.1:${upstream.address().port}`, '--port', '0', '--preview-port', '19006'], {
    env: { ...process.env, CHIPMUNKS_WEB_PREVIEW_ACCESS_KEY: 'fixture-key' }, windowsHide: true,
  });
  t.after(() => child.kill());
  const port = await new Promise((resolve, reject) => {
    let output = '';
    child.on('error', reject);
    child.on('exit', code => reject(new Error(`Preview fixture exited ${code}`)));
    child.stdout.on('data', data => {
      output += data;
      const match = /listening on http:\/\/localhost:(\d+)/.exec(output);
      if (match) resolve(match[1]);
    });
  });
  const base = `http://127.0.0.1:${port}`;
  const origin = 'http://localhost:19006';
  const statuses = '/api/v1/tplus-proxy/api/erp/tplus/purchase-receive/statuses';
  assert.equal((await fetch(base + statuses, { method: 'POST' })).status, 403);
  assert.equal((await fetch(base + statuses, { method: 'POST', headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await fetch(base + '/api/erp/auth', { headers: { Origin: origin } })).status, 404);
  assert.equal((await fetch(base + statuses, { headers: { Origin: origin } })).status, 405);
  const result = await fetch(base + statuses, { method: 'POST', body: '{}', headers: {
    Origin: origin, 'X-Backend-Access-Key': 'browser-value', 'X-Erp-Account-Key': 'fixture-account',
  } });
  assert.equal(result.headers.get('access-control-allow-origin'), origin);
  assert.deepEqual(await result.json(), { key: 'fixture-key', account: 'fixture-account' });
  assert.equal(upstreamCalls, 1);
});

integration('standalone preview refuses unrelated HTML and reuses a verified project session', {
  skip: process.platform !== 'win32', timeout: 120000,
}, async (t) => {
  const project = createHash('sha256').update(root.toUpperCase()).digest('hex').toUpperCase();
  const session = '0123456789abcdef0123456789abcdef';
  let publishIdentity = false;
  const listener = http.createServer((request, response) => {
    if (publishIdentity && request.url === '/_chipmunks/preview') {
      response.setHeader('X-Chipmunks-Preview-Project', project);
      response.setHeader('X-Chipmunks-Preview-Session', session);
    }
    response.setHeader('Content-Type', 'text/html');
    response.end('<html>preview fixture</html>');
  });
  t.after(() => listener.close());
  // Expo's localhost listener on Windows can be IPv6-only.
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '::1', resolve);
  });
  const run = () => new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(__dirname, 'start-local-web.ps1'), '-NoProxy', '-NoOpen',
      '-Port', String(listener.address().port), '-BackendBaseUrl', 'http://127.0.0.1:1'], {
      cwd: root, windowsHide: true,
      env: { ...process.env, BACKEND_ACCESS_KEY: 'fixture', BACKEND_ADMIN_KEY: 'fixture', EXPO_PUBLIC_BACKEND_ACCESS_KEY: 'fixture' },
    });
    t.after(() => child.kill());
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
  });
  const unrelated = await run();
  assert.equal(unrelated.code, 1, unrelated.output);
  assert.match(unrelated.output, /different or incomplete preview/);
  publishIdentity = true;
  const sameProject = await run();
  assert.equal(sameProject.code, 0, sameProject.output);
  assert.match(sameProject.output, /already running for this project/);
});
