import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { readConfig } from '../config.mjs';
import { startRuntime, hour } from '../runtime.mjs';
import { createProviders } from '../providers.mjs';

const login = {email: 'admin@example.test', password: 'local-test-installation-only'};

async function modelEndpoint(t) {
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const {model} = JSON.parse(Buffer.concat(body));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({choices: [{message: {content: JSON.stringify({code: model})}}]}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/v1`;
}

test('self-hosted ingress shares the live API, persisted mailbox and scheduled cleanup', {timeout: 30_000}, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'cloud-mail-linux-test-'));
  t.after(() => rm(dataDir, {recursive: true, force: true}));
  const web = join(dataDir, 'web');
  await mkdir(web);
  await writeFile(join(web, 'index.html'), '<!doctype html><title>Cloud Mail Test</title>');
  process.env.ASSET_DIR = web;
  const config = readConfig({
    DATA_DIR: dataDir, ADMIN_EMAIL: login.email, ADMIN_PASSWORD: login.password,
    MAIL_DOMAINS: '["example.test"]', WILDCARD_DOMAINS: '["*.tmp.example.test","*.demo.example.test"]',
    SMTP_HOSTNAME: 'mx.example.test',
    AI_PROVIDER: 'openai', AI_BASE_URL: await modelEndpoint(t), AI_MODEL: '123456',
  });
  let active;
  const request = async (path, {method = 'GET', body, token, code = 200} = {}) => {
    const response = await fetch(new URL(`/api${path}`, active.url), {
      method, headers: {'content-type': 'application/json', ...(token && {authorization: token})},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(result.code, code, `${path} ${result.message}`);
    return result.data;
  };
  try {
    active = await startRuntime(config);
    const {token: admin} = await request('/login', {method: 'POST', body: login});
    await request('/setting/set', {method: 'PUT', token: admin, body: {aiCode: 0}});
    const {token: publicToken} = await request('/public/genToken', {method: 'POST', body: login});
    const {list: [{email}]} = await request('/public/addUser', {
      token: publicToken, method: 'POST',
      body: {list: [{email: 'reader@tmp.example.test', enableRandomSubdomain: true}]},
    });
    assert.match(email, /^reader@[a-z0-9]+\.tmp\.example\.test$/);
    const recipient = to => active.internal('/recipient', {body: JSON.stringify({to})});
    assert.equal((await recipient(email)).status, 204);
    assert.equal((await recipient('reader@unknown.tmp.example.test')).status, 422);
    assert.equal((await recipient('reader@example.org')).status, 422);
    const subject = 'Isolated SMTP envelope test';
    const raw = [
      'From: Sender <sender@example.org>',
      `To: ${login.email}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="fixture"',
      '', '--fixture', 'Content-Type: text/plain; charset=UTF-8', '', 'mail body',
      '--fixture', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename="hello.txt"', '',
      'attachment bytes', '--fixture--', '',
    ].join('\r\n');
    assert.equal((await active.internal('/delivery', {body: raw, headers: {'x-mail-from': 'sender@example.org', 'x-mail-to': email}})).status, 204);
    const lookup = () => request('/public/emailList', {method: 'POST', token: publicToken, body: {toEmail: email, toEmailMatch: 'exact', size: 10}});
    const [message] = await lookup();
    assert.equal(message.subject, subject);
    assert.equal(message.toEmail, email);
    const detail = await request(`/allEmail/page/detail?emailId=${message.emailId}`, {token: admin});
    assert.equal(detail.code, '123456');
    assert.equal(detail.attList[0].filename, 'hello.txt');
    assert.equal((await (await fetch(new URL('/' + detail.attList[0].key, active.url))).text()).trim(), 'attachment bytes');
    assert.equal((await request('/allEmail/page?size=10&excludeSubject=Isolation', {token: admin})).list.length, 1);
    assert.equal((await request('/allEmail/page?size=10&excludeSubject=envelope', {token: admin})).list.length, 0);
    assert.equal((await request('/mobile/capabilities')).exactDetail, true);
    assert.match(await (await fetch(new URL('/all-mail', active.url))).text(), /Cloud Mail Test/);

    const filters = {subject, minAgeMinutes: 90};
    assert.equal((await request('/allEmail/cleanupRules/preview', {method: 'POST', token: admin, body: filters})).total, 0);
    const ruleId = randomUUID();
    await request(`/allEmail/cleanupRules/${ruleId}`, {
      method: 'PUT', token: admin, body: {revision: 0, filters, enabled: true, intervalHours: 1},
    });
    await active.runtime.dispose();
    active = await startRuntime({...config, password: ''});
    assert.equal((await lookup())[0].emailId, message.emailId);
    assert.equal((await (await fetch(new URL('/' + detail.attList[0].key, active.url))).text()).trim(), 'attachment bytes');
    const [rule] = await request('/allEmail/cleanupRules', {token: admin});
    assert.equal(rule.filters.minAgeMinutes, 90);
    assert.equal((await active.internal(`/cron?time=${rule.nextRunAt}`)).status, 204);
    assert.equal((await lookup()).length, 1);
    assert.equal((await active.internal(`/cron?time=${rule.nextRunAt + 2 * hour}`)).status, 204);
    assert.deepEqual(await lookup(), []);
    assert.equal((await fetch(new URL('/' + detail.attList[0].key, active.url))).status, 404);
  } finally {
    await active?.runtime.dispose();
    delete process.env.ASSET_DIR;
  }
});

test('SMTP adapters preserve envelope recipients, attachments, raw forwarding and model selection', async t => {
  const sent = [];
  const provider = createProviders({
    aiProvider: 'openai',
    aiBaseUrl: await modelEndpoint(t),
  }, {async sendMail(payload) { sent.push(payload); return {messageId: 'fixture'}; }});
  const call = (path, body, headers) => provider(new Request(`http://linux-provider${path}`, {method: 'POST', body, headers}));
  const response = await call('/send', JSON.stringify({
    from: {email: login.email, name: 'Admin'}, to: ['user@other.test'], bcc: ['bcc@other.test'],
    attachments: [{filename: 'hello.txt', type: 'text/plain', disposition: 'inline', contentId: 'a', content: 'aGVsbG8='}],
  }));
  assert.equal((await response.json()).messageId, 'fixture');
  assert.deepEqual(sent[0].from, {address: login.email, name: 'Admin'});
  assert.deepEqual(sent[0].bcc, ['bcc@other.test']);
  assert.equal(sent[0].attachments[0].content.toString(), 'hello');
  assert.equal(sent[0].attachments[0].cid, 'a');
  assert.ok((await call('/forward', 'unchanged raw MIME', {'x-mail-from': login.email, 'x-mail-to': 'forward@other.test'})).ok);
  assert.deepEqual(sent[1].envelope, {from: login.email, to: 'forward@other.test'});
  assert.equal(sent[1].raw.toString(), 'unchanged raw MIME');
  assert.deepEqual(await (await call('/ai', JSON.stringify({model: '123456', payload: {messages: []}}))).json(), {response: '{"code":"123456"}'});
});
