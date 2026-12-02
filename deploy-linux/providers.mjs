import nodemailer from 'nodemailer';

function createMailer(config) {
  if (config.transport === 'smtp') {
    const {hostname, port, username, password, protocol} = config.smtpUrl;
    return nodemailer.createTransport({
      host: hostname, port: Number(port) || (protocol === 'smtps:' ? 465 : 587),
      secure: protocol === 'smtps:',
      auth: username ? {user: decodeURIComponent(username), pass: decodeURIComponent(password)} : undefined,
      requireTLS: config.smtpUrl.protocol === 'smtp:',
      connectionTimeout: 15_000, socketTimeout: 45_000,
      disableFileAccess: true, disableUrlAccess: true,
    });
  }
  // Even when user-originated mail uses Resend, the local queue handles inbound forwarding.
  return nodemailer.createTransport({
    sendmail: true, path: '/usr/sbin/sendmail', newline: 'windows',
    disableFileAccess: true, disableUrlAccess: true,
  });
}

async function aiResponse(config, {model, payload}) {
  const cloudflare = config.aiProvider === 'cloudflare';
  if (!cloudflare && config.aiProvider !== 'openai') throw new Error('AI is unconfigured');
  const url = cloudflare
    ? `https://api.cloudflare.com/client/v4/accounts/${config.aiAccount}/ai/run/${model.split('/').map(encodeURIComponent).join('/')}`
    : `${config.aiBaseUrl}/chat/completions`;
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: {
      'content-type': 'application/json',
      ...(config.aiToken && {authorization: `Bearer ${config.aiToken}`}),
    },
    body: JSON.stringify(cloudflare ? payload : {...payload, model}),
  });
  if (!response.ok) throw new Error(`AI service returned HTTP ${response.status}`);
  const result = await response.json();
  if (cloudflare) {
    if (!result.success) throw new Error('Cloudflare AI did not return a result');
    return result.result;
  }
  return {response: result.choices?.[0]?.message?.content};
}

export function createProviders(config, mailer = createMailer(config)) {
  return async request => {
    if (request.method !== 'POST') return new Response(null, {status: 405});
    const path = new URL(request.url).pathname;
    try {
      if (path === '/ai') return Response.json(await aiResponse(config, await request.json()));
      if (path === '/forward') {
        const from = request.headers.get('x-mail-from');
        const to = request.headers.get('x-mail-to');
        const raw = Buffer.from(await request.arrayBuffer());
        const {messageId} = await mailer.sendMail({raw, envelope: {from, to}});
        return Response.json({messageId});
      }
      if (path === '/send') {
        const {from, attachments, ...mail} = await request.json();
        const {messageId} = await mailer.sendMail({
          ...mail,
          from: {address: from.email, name: from.name},
          attachments: attachments?.map(file => ({
            filename: file.filename,
            content: Buffer.from(file.content, 'base64'),
            contentType: file.type, contentDisposition: file.disposition, cid: file.contentId,
          })),
        });
        return Response.json({messageId});
      }
      return new Response(null, {status: 404});
    } catch (error) {
      console.error('Linux mail provider failed', path, error.code || error.name);
      return new Response(path === '/ai' ? 'AI provider unavailable' : 'Mail transport unavailable', {status: 502});
    }
  };
}
