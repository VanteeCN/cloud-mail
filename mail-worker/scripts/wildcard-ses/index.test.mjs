import assert from 'node:assert/strict';
import { test } from 'node:test';
import { S3Client } from '@aws-sdk/client-s3';
import { handler } from './index.mjs';

Object.assign(process.env, {
	WILDCARD_SES_BUCKET: 'private-test-bucket',
	WILDCARD_SES_PREFIX: 'cloud-mail/',
	WILDCARD_SES_DOMAIN: 'tmp.example.test',
	WILDCARD_INBOUND_URL: 'https://mail.example.test/api/inbound/wildcard',
	WILDCARD_INBOUND_TOKEN: 'test-gateway-token',
});

const rawMessage = Buffer.from('From: display@example.test\r\nTo: display@example.test\r\n\r\nRaw MIME');

function receipt(recipients, source = 'sender@example.test') {
	return {
		Records: [{
			eventSource: 'aws:ses',
			ses: {
				mail: { messageId: 'aws-delivery-id', source, destination: ['unmatched@a.tmp.example.test'] },
				receipt: { recipients },
			},
		}],
	};
}

function mockS3(t) {
	return t.mock.method(S3Client.prototype, 'send', async command => {
		assert.deepEqual(command.input, { Bucket: 'private-test-bucket', Key: 'cloud-mail/aws-delivery-id' });
		return { Body: { transformToByteArray: async () => rawMessage } };
	});
}

test('delivers the original message only to matching SMTP envelope recipients', async t => {
	const read = mockS3(t);
	const delivered = [];
	t.mock.method(globalThis, 'fetch', async (target, options) => {
		assert.equal(target.href, process.env.WILDCARD_INBOUND_URL);
		assert.equal(options.headers.get('Authorization'), 'Bearer test-gateway-token');
		assert.equal(options.headers.get('X-Envelope-From'), 'sender@example.test');
		assert.equal(options.headers.get('X-Delivery-Id'), 'aws-delivery-id');
		assert.equal(options.headers.get('Content-Type'), 'message/rfc822');
		assert.equal(options.redirect, 'error');
		assert.deepEqual(options.body, rawMessage);
		delivered.push(options.headers.get('X-Envelope-To'));
		return new Response(null, { status: 204 });
	});

	await handler(receipt([
		'first@a.tmp.example.test', 'second@B.tmp.example.test', 'first@a.tmp.example.test',
		'base@tmp.example.test', 'deep@a.b.tmp.example.test', 'other@a.other.example.test',
	]));
	assert.equal(read.mock.callCount(), 1);
	assert.deepEqual(delivered, ['first@a.tmp.example.test', 'second@B.tmp.example.test']);
});

test('finishes other recipients and propagates transient failure for Lambda to retry', async t => {
	mockS3(t);
	const delivered = [];
	t.mock.method(globalThis, 'fetch', async (_target, options) => {
		const recipient = options.headers.get('X-Envelope-To');
		assert.equal(options.headers.get('X-Envelope-From'), null);
		delivered.push(recipient);
		return new Response(null, { status: recipient.startsWith('retry@') ? 503 : 422 });
	});

	await assert.rejects(handler(receipt(['retry@a.tmp.example.test', 'missing@b.tmp.example.test'], '<>')), /HTTP 503/);
	assert.deepEqual(delivered, ['retry@a.tmp.example.test', 'missing@b.tmp.example.test']);
	await handler(receipt(['missing@b.tmp.example.test'], '<>'));
});
