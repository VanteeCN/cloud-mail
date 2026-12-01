import { processInboundEmail } from './email';
import { isWildcardDeliveryRecorded } from './wildcard-delivery';
import { getWildcardMailDomains, isWildcardMailAddress } from '../utils/mail-domains';
import verifyUtils from '../utils/verify-utils';

const MAX_RAW_EMAIL_BYTES = 25 * 1024 * 1024;
const DELIVERY_ID = /^[a-z0-9][a-z0-9._:=+-]{0,199}$/i;
const encoder = new TextEncoder();

async function authorize(request, token) {
	const authorization = request.headers.get('Authorization');
	if (!authorization?.startsWith('Bearer ')) return false;
	const [provided, expected] = await Promise.all([
		crypto.subtle.digest('SHA-256', encoder.encode(authorization.slice(7))),
		crypto.subtle.digest('SHA-256', encoder.encode(token)),
	]);
	return crypto.subtle.timingSafeEqual(provided, expected);
}

async function readRawEmail(body) {
	const reader = body.getReader();
	const chunks = [];
	let bytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > MAX_RAW_EMAIL_BYTES) {
				await reader.cancel();
				return null;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return new Blob(chunks).arrayBuffer();
}

export async function handleWildcardInbound(request, env, ctx) {
	if (!getWildcardMailDomains(env).length) return new Response(null, { status: 404 });
	if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
	if (!await authorize(request, env.WILDCARD_INBOUND_TOKEN)) return new Response(null, { status: 401 });

	const contentType = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
	if (contentType !== 'message/rfc822') return new Response(null, { status: 415 });

	const deliveryId = request.headers.get('X-Delivery-Id') || '';
	const to = (request.headers.get('X-Envelope-To') || '').trim().toLowerCase();
	const from = (request.headers.get('X-Envelope-From') || '').trim();
	if (!DELIVERY_ID.test(deliveryId) || to.length > 254 || !verifyUtils.isEmail(to)
		|| (from && from !== '<>' && (from.length > 254 || !verifyUtils.isEmail(from)))) {
		return new Response(null, { status: 400 });
	}
	if (!isWildcardMailAddress(env, to)) return new Response(null, { status: 422 });
	if (!request.body) return new Response(null, { status: 400 });
	if (Number(request.headers.get('Content-Length')) > MAX_RAW_EMAIL_BYTES) {
		return new Response(null, { status: 413 });
	}

	try {
		if (await isWildcardDeliveryRecorded({ env }, deliveryId, to)) return new Response(null, { status: 204 });

		const raw = await readRawEmail(request.body);
		if (!raw) return new Response(null, { status: 413 });
		if (!raw.byteLength) return new Response(null, { status: 400 });

		let rejected;
		await processInboundEmail({
			to,
			from: from === '<>' ? '' : from,
			raw,
			setReject(reason) { rejected = reason; },
		}, env, ctx, deliveryId);
		const status = rejected === 'Service suspended' ? 503 : rejected ? 422 : 204;
		return new Response(null, { status });
	} catch (error) {
		console.error('Wildcard inbound delivery failed', error?.name);
		return new Response(null, { status: 500 });
	}
}
