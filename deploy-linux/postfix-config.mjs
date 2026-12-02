import { writeFile } from 'node:fs/promises';
import { readConfig, relayDomains } from './config.mjs';
import { messageSize } from './ingress.mjs';

const config = readConfig();
await writeFile('/etc/postfix/cloud-mail-domains', relayDomains(config), {mode: 0o644});
console.log(config.smtpHostname);
console.log(messageSize);
