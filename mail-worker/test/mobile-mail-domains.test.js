import { describe, expect, it } from 'vitest';
import { isMailAddressOnSite, isWildcardMailAddress, matchMailDomain, resolveMailboxAddress } from '../src/utils/mail-domains';

const env = {
	domain: '["example.test","existing.tmp.example.test"]',
	wildcard_domains: ['*.tmp.example.test'],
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

	it('uses every suffix in a multi-zone Cloudflare JSON variable', () => {
		const settings = { ...env, wildcard_domains: '["*.tmp.example.test","*.letters.example.net"]' };
		for (const domain of ['tmp.example.test', 'letters.example.net']) {
			expect(isWildcardMailAddress(settings, 'code@abc.' + domain)).toBe(true);
			const address = resolveMailboxAddress(settings, { name: 'code', domain, enableRandomSubdomain: true });
			expect(isWildcardMailAddress(settings, address)).toBe(true);
			expect(address.endsWith('.' + domain)).toBe(true);
		}
		expect(isWildcardMailAddress(settings, 'code@a.b.letters.example.net')).toBe(false);
	});

	it('enables only explicitly configured patterns for native mail', () => {
		const address = 'code@a81.tmp.example.test';
		for (const setting of [undefined, 'not json', [], ['*.test'], ['*.*.example.test'], 'example.test']) {
			expect(isMailAddressOnSite({ ...env, wildcard_domains: setting }, address)).toBe(false);
		}
		expect(isMailAddressOnSite({ ...env, wildcard_domains: '["*.tmp.example.test"]' }, address)).toBe(true);
	});

	it('distinguishes out-of-scope DNS deliveries from established mail routes', () => {
		expect(matchMailDomain(env, 'code@x.y.tmp.example.test')).toBe('invalid-wildcard');
		expect(matchMailDomain(env, 'code@-invalid.tmp.example.test')).toBe('invalid-wildcard');
		expect(matchMailDomain(env, 'code@existing.tmp.example.test')).toBe('exact');
		expect(matchMailDomain(env, 'code@somewhere.test')).toBeNull();
		const overlapping = { ...env, wildcard_domains: ['*.example.test', '*.tmp.example.test'] };
		expect(matchMailDomain(overlapping, 'code@a.tmp.example.test')).toBe('wildcard');
	});

	it('can generate a random child of an allowed base for either API input format', () => {
		const input = { name: 'code', domain: 'Tmp.Example.Test', enableRandomSubdomain: true };
		const first = resolveMailboxAddress(env, input);
		const second = resolveMailboxAddress(env, { email: 'code@tmp.example.test', enableRandomSubdomain: true });
		for (const address of [first, second]) {
			expect(address).toMatch(/^code@[a-z0-9]+\.tmp\.example\.test$/);
			expect(isWildcardMailAddress(env, address)).toBe(true);
		}
		expect(first).not.toBe(second);
		for (const domain of ['example.test', 'extra.tmp.example.test', 'elsewhere.test']) {
			expect(() => resolveMailboxAddress(env, { ...input, domain })).toThrow();
		}
		expect(() => resolveMailboxAddress(env, { ...input, name: undefined })).toThrow();
		expect(() => resolveMailboxAddress(env, { ...input, name: 'x'.repeat(65) })).toThrow();
	});

	it('preserves caller-supplied addresses unless random generation is requested', () => {
		const email = 'code@myteam.tmp.example.test';
		expect(resolveMailboxAddress(env, { email })).toBe(email);
		expect(resolveMailboxAddress(env, { email, enableRandomSubdomain: false })).toBe(email);
	});
});
