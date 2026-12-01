import { describe, expect, it } from 'vitest';
import { isMailAddressOnSite, isWildcardMailAddress } from '../src/utils/mail-domains';

const env = {
	domain: '["example.test","existing.tmp.example.test"]',
	wildcard_domains: ['*.tmp.example.test'],
	WILDCARD_INBOUND_TOKEN: 'isolated-test-token-for-wildcard-mail',
};

describe('mail domain configuration', () => {
	it('matches one valid subdomain label', () => {
		expect(isWildcardMailAddress(env, 'code@A81.tmp.example.test')).toBe(true);
		for (const address of ['code@tmp.example.test', 'code@a.b.tmp.example.test',
			'code@-a.tmp.example.test', 'code@a.tmp.example.test.external.test',
			'@a.tmp.example.test', 'x'.repeat(65) + '@a.tmp.example.test']) {
			expect(isWildcardMailAddress(env, address)).toBe(false);
		}
	});

	it('keeps explicit domains on their existing receiving path', () => {
		expect(isMailAddressOnSite(env, 'code@EXAMPLE.TEST')).toBe(true);
		expect(isMailAddressOnSite(env, 'code@test')).toBe(false);
		expect(isMailAddressOnSite(env, 'code@existing.tmp.example.test')).toBe(true);
		expect(isWildcardMailAddress(env, 'code@existing.tmp.example.test')).toBe(false);
	});

	it('requires an inbound secret and a valid wildcard configuration', () => {
		expect(isMailAddressOnSite({ ...env, WILDCARD_INBOUND_TOKEN: '' }, 'code@a81.tmp.example.test')).toBe(false);
		expect(isMailAddressOnSite({ ...env, wildcard_domains: 'not json' }, 'code@a81.tmp.example.test')).toBe(false);
		expect(isMailAddressOnSite({ ...env, wildcard_domains: '["*.tmp.example.test"]' }, 'code@a81.tmp.example.test')).toBe(true);
	});
});
