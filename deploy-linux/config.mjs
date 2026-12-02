import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function hostname(value) {
  return typeof value === 'string' && value.length <= 253 && value.includes('.') && value.split('.').every(label => dnsLabel.test(label));
}

function domains(value, wildcard = false) {
  const key = wildcard ? 'WILDCARD_DOMAINS' : 'MAIL_DOMAINS';
  let list;
  try { list = JSON.parse(value || '[]'); } catch { throw new Error(`${key} must be a JSON array`); }
  if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) throw new Error(`${key} must be a JSON array of domains`);
  list = [...new Set(list.map(item => item.trim().toLowerCase()))];
  if (list.some(item => wildcard ? !item.startsWith('*.') || !hostname(item.slice(2)) : !hostname(item))) {
    throw new Error(`${key} contains an invalid domain`);
  }
  return list;
}

function url(value, protocols, key) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error(`${key} must be a URL`); }
  if (!protocols.includes(parsed.protocol) || !parsed.hostname) throw new Error(`${key} uses an unsupported protocol`);
  return parsed;
}

export function readConfig(env = process.env) {
  const exact = domains(env.MAIL_DOMAINS);
  const wildcard = domains(env.WILDCARD_DOMAINS, true);
  const admin = env.ADMIN_EMAIL?.trim().toLowerCase() || '';
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(admin) || !exact.includes(admin.split('@')[1])) {
    throw new Error('ADMIN_EMAIL must be an address in MAIL_DOMAINS');
  }
  const smtpHostname = (env.SMTP_HOSTNAME || '').toLowerCase();
  if (!hostname(smtpHostname)) throw new Error('SMTP_HOSTNAME must be a fully qualified domain name');

  const transport = env.OUTBOUND_TRANSPORT || 'postfix';
  if (!['postfix', 'smtp', 'resend'].includes(transport)) throw new Error('Invalid OUTBOUND_TRANSPORT');
  const smtpUrl = transport === 'smtp' ? url(env.SMTP_URL, ['smtp:', 'smtps:'], 'SMTP_URL') : null;

  const aiProvider = env.AI_PROVIDER || '';
  if (aiProvider && !['cloudflare', 'openai'].includes(aiProvider)) throw new Error('Invalid AI_PROVIDER');
  if (aiProvider === 'cloudflare' && (!/^[a-f0-9]{32}$/i.test(env.AI_CF_ACCOUNT || '') || !env.AI_TOKEN)) {
    throw new Error('AI_CF_ACCOUNT and AI_TOKEN are required for Cloudflare AI');
  }
  const aiBaseUrl = aiProvider === 'openai' ? url(env.AI_BASE_URL, ['http:', 'https:'], 'AI_BASE_URL').href.replace(/\/+$/, '') : null;
  if (aiProvider === 'openai' && !env.AI_MODEL) throw new Error('AI_MODEL is required for an OpenAI-compatible endpoint');
  const secret = env.JWT_SECRET || '';
  if (secret && !/^[a-zA-Z0-9_-]{32,256}$/.test(secret)) throw new Error('JWT_SECRET must have 32–256 URL-safe characters');

  return {
    exact, wildcard, admin, smtpHostname, transport, smtpUrl, secret,
    password: env.ADMIN_PASSWORD || '',
    dataDir: env.DATA_DIR || '/data',
    trustProxy: env.TRUST_PROXY === '1',
    analysisCache: env.ANALYSIS_CACHE === '1',
    projectLink: env.PROJECT_LINK !== '0',
    aiProvider, aiBaseUrl, aiAccount: env.AI_CF_ACCOUNT, aiToken: env.AI_TOKEN,
    aiModel: env.AI_MODEL || '@cf/meta/llama-3.1-8b-instruct-fast',
  };
}

export async function signingSecret(config) {
  const path = join(config.dataDir, 'jwt-secret');
  const generated = config.secret || randomBytes(32).toString('base64url');
  try {
    await writeFile(path, generated, { mode: 0o600, flag: 'wx' });
    return generated;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const saved = (await readFile(path, 'utf8')).trim();
    if (!/^[a-zA-Z0-9_-]{32,256}$/.test(saved)) throw new Error('Invalid signing key in the volume');
    if (config.secret && saved !== config.secret) throw new Error('JWT_SECRET differs from the signing key in the volume');
    return saved;
  }
}

export function relayDomains({exact, wildcard}) {
  const literal = domain => domain.replaceAll('.', '\\.');
  const label = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
  return [
    ...exact.map(domain => `/^${literal(domain)}$/ OK`),
    ...wildcard.map(pattern => `/^${label}\\.${literal(pattern.slice(2))}$/ OK`),
  ].join('\n') + '\n';
}
