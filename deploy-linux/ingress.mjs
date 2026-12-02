import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { SMTPServer } from 'smtp-server';

export const messageSize = 25 * 1024 * 1024;
const lmtpPort = 2525;
const policyPort = 10027;
const loopback = '127.0.0.1';
const temporary = '4.3.5 Mail service temporarily unavailable';

async function policy(socket, internal) {
  // Postfix reuses this connection and sends one blank-line terminated record per recipient.
  const lines = createInterface({input: socket, crlfDelay: Infinity});
  let to = '';
  for await (const line of lines) {
    if (line.startsWith('recipient=')) to = line.slice('recipient='.length);
    if (line) continue;
    let action = `451 ${temporary}`;
    try {
      const result = await internal('/recipient', {body: JSON.stringify({to})});
      if (result.ok) action = 'DUNNO';
      if (result.status === 422) action = `550 5.1.1 ${await result.text()}`;
    } catch (error) {
      console.error('SMTP recipient check failed', error.name);
    }
    if (!socket.destroyed) socket.write(`action=${action}\n\n`);
    to = '';
  }
}

function smtpError(code, message) {
  return Object.assign(new Error(message), {responseCode: code});
}

async function deliver(stream, envelope, internal) {
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length <= messageSize) chunks.push(chunk);
  }
  if (length > messageSize || stream.sizeExceeded) throw smtpError(552, '5.3.4 Message too large');
  const body = Buffer.concat(chunks, length);
  const replies = [];
  for (const {address} of envelope.rcptTo) {
    let reply = smtpError(451, temporary);
    try {
      const result = await internal('/delivery', {
        body, headers: {'x-mail-from': envelope.mailFrom.address || '', 'x-mail-to': address},
      });
      if (result.ok) reply = '2.0.0 Delivered to Cloud Mail';
      if (result.status === 422) reply = smtpError(550, `5.7.1 ${await result.text()}`);
    } catch (error) {
      console.error('LMTP delivery failed', error.name);
    }
    replies.push(reply);
  }
  return replies;
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, loopback, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

export async function startIngress(config, internal) {
  const policyServer = createServer(socket => {
    socket.setTimeout(300_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    policy(socket, internal).catch(() => socket.destroy());
  });
  const deliveryServer = new SMTPServer({
    name: config.smtpHostname, lmtp: true, authOptional: true,
    disabledCommands: ['AUTH', 'STARTTLS'], disableReverseLookup: true, size: messageSize,
    onData(stream, session, callback) {
      deliver(stream, session.envelope, internal).then(
        replies => callback(null, replies),
        error => callback(error.responseCode ? error : smtpError(451, temporary)),
      );
    },
  });
  await Promise.all([listen(policyServer, policyPort), listen(deliveryServer, lmtpPort)]);
  return { close() { deliveryServer.close(); policyServer.closeAllConnections?.(); policyServer.close(); } };
}
