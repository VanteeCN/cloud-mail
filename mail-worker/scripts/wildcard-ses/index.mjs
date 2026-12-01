import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';

const s3 = new S3Client();
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
const DELIVERY_TIMEOUT_MS = 15_000;

function readConfig() {
	const bucket = process.env.WILDCARD_SES_BUCKET;
	const prefix = process.env.WILDCARD_SES_PREFIX ?? '';
	const domain = process.env.WILDCARD_SES_DOMAIN?.trim().toLowerCase();
	const token = process.env.WILDCARD_INBOUND_TOKEN;
	const url = process.env.WILDCARD_INBOUND_URL;

	if (!bucket || !token || !domain || !domain.includes('.') || !domain.split('.').every(label => DNS_LABEL.test(label))) {
		throw new Error('Set WILDCARD_SES_BUCKET, WILDCARD_SES_DOMAIN and WILDCARD_INBOUND_TOKEN.');
	}
	if (!URL.canParse(url)) {
		throw new Error('Set WILDCARD_INBOUND_URL to the Cloud Mail HTTPS endpoint.');
	}
	const target = new URL(url);
	if (target.protocol !== 'https:' || target.pathname !== '/api/inbound/wildcard' ||
		target.username || target.password || target.search || target.hash) {
		throw new Error('WILDCARD_INBOUND_URL must be the full HTTPS URL ending in /api/inbound/wildcard.');
	}
	return { bucket, prefix, domain, token, target };
}

function matchesWildcard(recipient, domain) {
	if (typeof recipient !== 'string') return false;
	const at = recipient.lastIndexOf('@');
	if (at <= 0) return false;
	const suffix = '.' + domain;
	const recipientDomain = recipient.slice(at + 1).toLowerCase();
	return recipientDomain.endsWith(suffix) && DNS_LABEL.test(recipientDomain.slice(0, -suffix.length));
}

async function readMessage(config, messageId) {
	let object;
	try {
		object = await s3.send(new GetObjectCommand({
			Bucket: config.bucket,
			Key: config.prefix + messageId,
		}));
	} catch {
		throw new Error('Could not fetch the original SES message from S3.');
	}
	if (object.ContentLength > MAX_MESSAGE_BYTES) {
		object.Body?.destroy();
		throw new Error('The original SES message exceeds the Cloud Mail limit of 25 MiB.');
	}
	try {
		return await object.Body.transformToByteArray();
	} catch {
		throw new Error('Could not read the original SES message from S3.');
	}
}

async function deliver(config, { from, recipient, messageId, rawMessage }) {
	let response;
	try {
		const headers = new Headers({
			Authorization: 'Bearer ' + config.token,
			'Content-Type': 'message/rfc822',
			'X-Envelope-To': recipient,
			'X-Delivery-Id': messageId,
		});
		if (from && from !== '<>') headers.set('X-Envelope-From', from);
		response = await fetch(config.target, {
			method: 'POST',
			headers,
			body: rawMessage,
			redirect: 'error',
			signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
		});
	} catch {
		throw new Error('Could not deliver an SES message to Cloud Mail.');
	}
	await response.body?.cancel().catch(() => {});
	if (response.ok || response.status === 422) return;
	throw new Error('Cloud Mail returned HTTP ' + response.status + '.');
}

export async function handler(event) {
	const config = readConfig();
	if (!Array.isArray(event?.Records) || !event.Records.length) {
		throw new Error('Expected an Amazon SES receipt event.');
	}

	const failures = new Set();
	for (const record of event.Records) {
		try {
			const { mail, receipt } = record.ses ?? {};
			if (record.eventSource !== 'aws:ses' || typeof mail?.messageId !== 'string' || !mail.messageId ||
				!Array.isArray(receipt?.recipients)) {
				throw new Error('Expected Amazon SES receipt metadata.');
			}

			const recipients = new Set(receipt.recipients.filter(recipient => matchesWildcard(recipient, config.domain)));
			if (!recipients.size) continue;

			const rawMessage = await readMessage(config, mail.messageId);
			for (const recipient of recipients) {
				try {
					await deliver(config, { from: mail.source, recipient, messageId: mail.messageId, rawMessage });
				} catch (error) {
					failures.add(error.message);
				}
			}
		} catch (error) {
			failures.add(error.message);
		}
	}
	if (failures.size) throw new Error([...failures].join(' '));
}
