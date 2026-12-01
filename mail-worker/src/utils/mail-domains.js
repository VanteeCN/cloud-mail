import emailUtils from './email-utils';
import verifyUtils from './verify-utils';

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function readMailDomains(value) {
	const domains = typeof value === 'string' ? JSON.parse(value) : value;
	if (!Array.isArray(domains) || domains.some(domain => typeof domain !== 'string')) {
		throw new TypeError('Mail domains must be a JSON array of strings');
	}
	return domains;
}

function isWildcardPattern(pattern) {
	if (!pattern.startsWith('*.') || pattern.length > 253) return false;
	const labels = pattern.slice(2).split('.');
	return labels.length >= 2 && labels.every(label => DNS_LABEL.test(label));
}

export function getWildcardMailDomains(env) {
	if (typeof env.WILDCARD_INBOUND_TOKEN !== 'string' || env.WILDCARD_INBOUND_TOKEN.length < 32
		|| !env.wildcard_domains) {
		return [];
	}
	try {
		const patterns = readMailDomains(env.wildcard_domains).map(domain => domain.trim().toLowerCase());
		return [...new Set(patterns.filter(isWildcardPattern))];
	} catch {
		return [];
	}
}

export function matchesWildcardDomain(domain, pattern) {
	if (!isWildcardPattern(pattern) || domain.length > 253) return false;
	const suffix = pattern.slice(1).toLowerCase();
	return domain.toLowerCase().endsWith(suffix) && DNS_LABEL.test(domain.slice(0, -suffix.length));
}

function isConfiguredWildcard(env, domain, address) {
	return getWildcardMailDomains(env).some(pattern => matchesWildcardDomain(domain, pattern))
		&& address.length <= 254 && emailUtils.getName(address).length <= 64 && verifyUtils.isEmail(address);
}

function isConfiguredDomain(env, domain) {
	try {
		return readMailDomains(env.domain ?? []).some(entry => entry.toLowerCase() === domain);
	} catch {
		// Invalid explicit configuration must not implicitly allow a domain.
		return false;
	}
}

export function isWildcardMailAddress(env, address) {
	const domain = emailUtils.getDomain(address).toLowerCase();
	return isConfiguredWildcard(env, domain, address) && !isConfiguredDomain(env, domain);
}

export function isMailAddressOnSite(env, address) {
	const domain = emailUtils.getDomain(address).toLowerCase();
	return Boolean(domain && (isConfiguredDomain(env, domain) || isConfiguredWildcard(env, domain, address)));
}
