import { WorkerEntrypoint } from 'cloudflare:workers';
import worker from '../mail-worker/src/index.js';
import settingService from '../mail-worker/src/service/setting-service.js';
import accountService from '../mail-worker/src/service/account-service.js';
import userService from '../mail-worker/src/service/user-service.js';
import roleService from '../mail-worker/src/service/role-service.js';
import emailUtils from '../mail-worker/src/utils/email-utils.js';
import { matchMailDomain, isMailAddressOnSite } from '../mail-worker/src/utils/mail-domains.js';
import { isDel, settingConst, userConst } from '../mail-worker/src/const/entity-const.js';
export { MailHub } from '../mail-worker/src/index.js';

const lastCron = 'linux:schedule:last-hour';
const hour = 3_600_000;

async function call(binding, path, init) {
  const response = await binding.fetch(`http://linux-provider${path}`, init);
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function sendRaw(env, {from, to, raw}) {
  if (isMailAddressOnSite(env, to)) throw new Error('Forwarding requires an external address');
  return call(env.providers, '/forward', {
    method: 'POST',
    headers: {'x-mail-from': from, 'x-mail-to': to},
    body: raw,
  });
}

function services(env) {
  return {
    ...env,
    ...(env.smtp_send && { email: { async send({attachments, ...mail}) {
      const encoded = attachments?.map(({content, ...file}) => ({...file, content: bytesToBase64(content)}));
      return call(env.providers, '/send', {method: 'POST', body: JSON.stringify({...mail, attachments: encoded})});
    } } }),
    forward: {send: message => sendRaw(env, message)},
    ...(env.ai_enabled && { ai: { run: (model, payload) =>
      call(env.providers, '/ai', {method: 'POST', body: JSON.stringify({model, payload})}),
    } }),
  };
}

// Reject invalid recipients during SMTP RCPT, before Postfix accepts a message into its queue.
async function recipientRejection(env, to) {
  const local = matchMailDomain(env, to);
  if (local !== 'exact' && local !== 'wildcard') return 'Recipient not found';
  const c = {env};
  const settings = await settingService.query(c);
  if (settings.receive === settingConst.receive.CLOSE) return 'Service suspended';

  const base = emailUtils.getBaseEmail(to);
  const account = await accountService.selectByEmailIncludeDel(c, to)
    ?? (base !== to ? await accountService.selectByEmailIncludeDel(c, base) : null);
  if (!account) {
    return local === 'wildcard' || settings.noRecipient === settingConst.noRecipient.CLOSE ? 'Recipient not found' : undefined;
  }
  const owner = await userService.selectByIdIncludeDel(c, account.userId);
  if (!owner || (local === 'wildcard' && (account.isDel !== isDel.NORMAL || owner.isDel !== isDel.NORMAL || owner.status !== userConst.status.NORMAL))) {
    return 'Recipient not found';
  }
  if (owner.email === env.admin) return;
  const role = await roleService.selectByUserId(c, account.userId);
  if (!role || !roleService.hasAvailDomainPerm(role.availDomain, to, env)) return 'Recipient not authorized';
}

export class LinuxControl extends WorkerEntrypoint {
  async fetch(request) {
    if (request.headers.get('authorization') !== this.env.linux_control_token) return new Response(null, {status: 404});
    const env = services(this.env);
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response(null, {status: 405});
    if (url.pathname === '/bootstrap') {
      const response = await worker.fetch(new Request(`http://bootstrap/api/init/${env.jwt_secret}`), env, this.ctx);
      if (!response.ok || await response.text() !== 'success') return new Response('Database initialization failed', {status: 500});
      if (!await userService.selectByEmailIncludeDel({env}, env.admin)) {
        return new Response('Set ADMIN_PASSWORD to create the first administrator', {status: 409});
      }
      if (!(await env.kv.get(lastCron))) await env.kv.put(lastCron, String(Math.floor(Date.now() / hour) * hour));
      return new Response(null, {status: 204});
    }
    if (url.pathname === '/cron') {
      const tick = Number(url.searchParams.get('time'));
      if (!Number.isSafeInteger(tick) || tick <= 0 || tick % hour !== 0) return new Response(null, {status: 400});
      if (tick > Number(await env.kv.get(lastCron))) {
        await worker.scheduled({cron: '0 * * * *', scheduledTime: tick}, env, this.ctx);
        await env.kv.put(lastCron, String(tick));
      }
      return new Response(null, {status: 204});
    }
    if (url.pathname === '/recipient') {
      const {to} = await request.json();
      const reject = await recipientRejection(env, to);
      return reject ? new Response(reject, {status: 422}) : new Response(null, {status: 204});
    }
    if (url.pathname === '/delivery') {
      const from = request.headers.get('x-mail-from') || '';
      const to = request.headers.get('x-mail-to') || '';
      if (!isMailAddressOnSite(env, to)) return new Response('Recipient not found', {status: 422});
      const raw = await request.arrayBuffer();
      let rejection;
      await worker.email({
        from, to, rawSize: raw.byteLength, raw: new Blob([raw]).stream(),
        setReject(reason) { rejection = reason; },
        forward(address) { return sendRaw(env, {raw, from: env.admin, to: address}); },
      }, env, this.ctx);
      return rejection ? new Response(rejection, {status: 422}) : new Response(null, {status: 204});
    }
    return new Response(null, {status: 404});
  }
}

export default {
  fetch(request, env, ctx) {
    return worker.fetch(request, services(env), ctx);
  },
};
