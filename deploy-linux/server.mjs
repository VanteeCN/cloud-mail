import { createServer } from 'node:http';
import { isIP } from 'node:net';
import httpProxy from 'http-proxy';
import { readConfig } from './config.mjs';
import { startRuntime, hour } from './runtime.mjs';
import { startIngress } from './ingress.mjs';

// Only this listener is exposed. Keep the runtime control plane on loopback.
function prepareRequest(request, trustProxy) {
  let path;
  try {
    if (!request.url.startsWith('/') || request.url.startsWith('//')) return null;
    path = new URL(decodeURIComponent(request.url.split('?')[0]), 'http://localhost').pathname;
  } catch {
    return null;
  }
  if (/^\/(api\/init(?:\/|$)|cdn-cgi(?:\/|$))/i.test(path)) return null;

  const forwarded = request.headers['x-forwarded-for']?.split(',').at(-1)?.trim();
  const clientIp = trustProxy && forwarded && isIP(forwarded) ? forwarded : request.socket.remoteAddress;
  for (const name of Object.keys(request.headers)) {
    if (/^(mf-|x-miniflare-|cf-|x-forwarded-)/i.test(name)) delete request.headers[name];
  }
  request.headers['x-forwarded-for'] = clientIp;
  return path;
}

const config = readConfig();
const {runtime, url, internal} = await startRuntime(config);
const ingress = await startIngress(config, internal);
const proxy = httpProxy.createProxyServer({target: url.origin, xfwd: false, proxyTimeout: 120_000});
proxy.on('error', (error, request, response) => {
  if (response.writeHead && !response.headersSent) response.writeHead(502).end('Mail service unavailable');
  else response.destroy();
});

const web = createServer((request, response) => {
  const path = prepareRequest(request, config.trustProxy);
  if (!path) return response.writeHead(404).end();
  if (path === '/healthz') return response.writeHead(200).end('ok');
  proxy.web(request, response);
});
web.on('upgrade', (request, socket, head) => {
  if (prepareRequest(request, config.trustProxy) !== '/realtime') return socket.destroy();
  proxy.ws(request, socket, head);
});
await new Promise((resolve, reject) => {
  web.once('error', reject);
  web.listen(8080, '0.0.0.0', resolve);
});

let scheduledThrough = 0;
let running = false;
async function hourly() {
  const tick = Math.floor(Date.now() / hour) * hour;
  if (running || tick <= scheduledThrough) return;
  running = true;
  try {
    const result = await internal(`/cron?time=${tick}`);
    if (!result.ok) throw new Error(`HTTP ${result.status}`);
    scheduledThrough = tick;
  } catch (error) {
    console.error('Scheduled mail cleanup failed', error.message);
  } finally {
    running = false;
  }
}
const timer = setInterval(hourly, 15_000);
void hourly();
console.log('Cloud Mail is ready on HTTP 8080 with local SMTP delivery');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  web.close();
  ingress.close();
  await runtime.dispose();
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
