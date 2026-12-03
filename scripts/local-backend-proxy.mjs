import http from 'node:http';
import https from 'node:https';
import { Buffer } from 'node:buffer';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index], process.argv[index + 1]);
}

const targetBaseUrl = new URL(
  args.get('--target') ||
  process.env.CHANJET_PROXY_TARGET_WUXI_DUNENG ||
  process.env.CHANJET_PROXY_TARGET ||
  'http://localhost:8080'
);
if (!['http:', 'https:'].includes(targetBaseUrl.protocol) || targetBaseUrl.username || targetBaseUrl.password) {
  throw new Error('Preview upstream must be an HTTP(S) address without embedded credentials.');
}
const port = Number(args.get('--port') || 19007);
const previewPort = Number(args.get('--preview-port') || 19006);
const allowedOrigins = new Set([`http://localhost:${previewPort}`, `http://127.0.0.1:${previewPort}`]);
const backendAccessKey = process.env.CHIPMUNKS_WEB_PREVIEW_ACCESS_KEY || '';
const previewSession = process.env.CHIPMUNKS_WEB_PREVIEW_SESSION;
const previewProject = process.env.CHIPMUNKS_WEB_PREVIEW_PROJECT;
const gatewayPrefix = '/api/v1/tplus-proxy';
const routes = new Map([
  ['/api/erp/health', 'GET'],
  ['/api/erp/tplus/purchase-receive/statuses', 'POST'],
  ['/api/erp/tplus/current-stock/query', 'POST'],
  ['/tplus/api/v2/SaleDispatchOpenApi/GetVoucherDTO', 'POST'],
  ['/tplus/api/v2/PurchaseReceiveOpenApi/FindVoucherList', 'POST'],
  ['/tplus/api/v2/PurchaseReceiveOpenApi/GetVoucherDTO', 'POST'],
]);
const forwardedHeaders = ['accept', 'content-type', 'x-erp-account-key', 'x-erp-cache-mode'];

const readRequestBody = (request) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });

const setCorsHeaders = (origin, response) => {
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Vary', 'Origin');
  response.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', forwardedHeaders.join(', '));
};

const copyResponseHeaders = (upstreamResponse, response) => {
  Object.entries(upstreamResponse.headers).forEach(([key, value]) => {
    const normalizedKey = key.toLowerCase();
    if (
      normalizedKey.startsWith('access-control-') ||
      normalizedKey === 'set-cookie' ||
      normalizedKey === 'connection' ||
      normalizedKey === 'keep-alive' ||
      normalizedKey === 'transfer-encoding'
    ) {
      return;
    }

    if (value !== undefined) {
      response.setHeader(key, value);
    }
  });
};

const requestUpstream = (targetUrl, options) =>
  new Promise((resolve, reject) => {
    const transport = targetUrl.protocol === 'https:' ? https : http;
    const request = transport.request(
      targetUrl,
      {
        headers: options.headers,
        method: options.method,
        timeout: 65000,
      },
      (upstreamResponse) => {
        const chunks = [];
        upstreamResponse.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        upstreamResponse.on('end', () => {
          resolve({
            body: Buffer.concat(chunks),
            headers: upstreamResponse.headers,
            statusCode: upstreamResponse.statusCode || 502,
          });
        });
      }
    );

    request.on('timeout', () => {
      request.destroy(new Error('Upstream request timed out'));
    });
    request.on('error', reject);

    if (options.body?.length) {
      request.write(options.body);
    }

    request.end();
  });

const server = http.createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/_chipmunks/preview') {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (previewSession) response.setHeader('X-Chipmunks-Preview-Session', previewSession);
    if (previewProject) response.setHeader('X-Chipmunks-Preview-Project', previewProject);
    response.end(JSON.stringify({ service: 'chipmunks-preview-proxy', ready: true }));
    return;
  }
  const origin = request.headers.origin;
  if (!allowedOrigins.has(origin)) { response.writeHead(403).end(); return; }
  setCorsHeaders(origin, response);

  // Match the raw path before resolving it against the configured origin.
  // Only the SPA's ERP reads may receive the local proxy's credential.
  const pathname = (request.url || '').split('?')[0];
  const route = pathname.startsWith(gatewayPrefix) ? pathname.slice(gatewayPrefix.length) : pathname;
  const method = routes.get(route);
  if (!method) { response.writeHead(404).end(); return; }
  if (request.method === 'OPTIONS') {
    response.statusCode = request.headers['access-control-request-method'] === method ? 204 : 405;
    response.end();
    return;
  }
  if (request.method !== method) { response.writeHead(405).end(); return; }

  try {
    const targetUrl = new URL(request.url, targetBaseUrl.origin);
    const upstreamHeaders = Object.fromEntries(forwardedHeaders
      .filter(key => request.headers[key] !== undefined)
      .map(key => [key, request.headers[key]]));

    const body =
      request.method === 'GET' || request.method === 'HEAD'
        ? undefined
        : await readRequestBody(request);

    if (backendAccessKey) upstreamHeaders['x-backend-access-key'] = backendAccessKey;
    if (body?.length) {
      upstreamHeaders['content-length'] = String(body.length);
    }

    const upstreamResponse = await requestUpstream(targetUrl, {
      body,
      headers: upstreamHeaders,
      method: request.method,
    });

    response.statusCode = upstreamResponse.statusCode;
    copyResponseHeaders(upstreamResponse, response);
    setCorsHeaders(origin, response);
    response.end(upstreamResponse.body);
  } catch (error) {
    response.statusCode = 502;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(
      JSON.stringify({
        success: false,
        message: error instanceof Error ? error.message : 'Local proxy request failed',
      })
    );
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Local backend proxy listening on http://localhost:${server.address().port}`);
  console.log(`Forwarding to ${targetBaseUrl.origin}`);
});
