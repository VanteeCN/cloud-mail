import { Miniflare, Log, LogLevel } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createProviders } from './providers.mjs';
import { signingSecret } from './config.mjs';

export const hour = 3_600_000;

export async function startRuntime(config) {
  const secret = await signingSecret(config);
  const controlToken = randomBytes(32).toString('hex');
  const runtime = new Miniflare({
    host: '127.0.0.1',
    port: 0,
    cf: false,
    log: new Log(LogLevel.WARN),
    d1Persist: join(config.dataDir, 'd1'),
    kvPersist: join(config.dataDir, 'kv'),
    r2Persist: join(config.dataDir, 'r2'),
    durableObjectsPersist: join(config.dataDir, 'durable-objects'),
    workers: [
      {
        name: 'cloud-mail',
        compatibilityDate: '2025-06-04',
        compatibilityFlags: ['nodejs_compat'],
        modules: true,
        unsafeDirectSockets: [{host: '127.0.0.1', port: 0, entrypoint: 'LinuxControl'}],
        scriptPath: fileURLToPath(new URL('./dist/worker.mjs', import.meta.url)),
        bindings: {
          admin: config.admin,
          password: config.password,
          jwt_secret: secret,
          linux_control_token: controlToken,
          domain: config.exact,
          wildcard_domains: config.wildcard,
          analysis_cache: config.analysisCache,
          project_link: config.projectLink,
          orm_log: false,
          smtp_send: config.transport !== 'resend',
          ai_enabled: Boolean(config.aiProvider),
          ai_model: config.aiModel,
        },
        d1Databases: {db: 'cloud-mail'},
        kvNamespaces: {kv: 'cloud-mail'},
        r2Buckets: {r2: 'cloud-mail'},
        durableObjects: {ws: {className: 'MailHub', useSQLite: true}},
        // Untrusted mail can contain image URLs. Match Workers' public-network access for application fetches.
        outboundService: {network: {allow: ['public'], tlsOptions: {trustBrowserCas: true}}},
        serviceBindings: {providers: createProviders(config)},
        assets: {
          directory: process.env.ASSET_DIR || fileURLToPath(new URL('./dist/web/', import.meta.url)),
          binding: 'assets',
          routerConfig: {has_user_worker: true, invoke_user_worker_ahead_of_assets: true},
          assetConfig: {not_found_handling: 'single-page-application'},
        },
      },
    ],
  });
  try {
    const url = await runtime.ready;
    const control = await runtime.unsafeGetDirectURL('cloud-mail', 'LinuxControl');
    const internal = (path, init = {}) => fetch(new URL(path, control), {
      ...init,
      method: 'POST',
      headers: {...init.headers, authorization: controlToken},
      signal: AbortSignal.timeout(120_000),
    });
    const initialized = await internal('/bootstrap');
    if (!initialized.ok) throw new Error(await initialized.text());
    return {runtime, url, internal};
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
