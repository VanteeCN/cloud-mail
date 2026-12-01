import emailUtils from './email-utils';
import verifyUtils from './verify-utils';
import BizError from '../error/biz-error';
import { t } from '../i18n/i18n';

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
	if (!env.wildcard_domains) return [];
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

function isConfiguredDomain(env, domain) {
	try {
		return readMailDomains(env.domain ?? []).some(entry => entry.toLowerCase() === domain);
	} catch {
		// Invalid explicit configuration must not implicitly allow a domain.
		return false;
	}
}

export function matchMailDomain(env, address) {
	const domain = emailUtils.getDomain(address).toLowerCase();
	if (!domain) return null;
	if (isConfiguredDomain(env, domain)) return 'exact';

	// DNS can deliver deeper descendants to a wildcard MX. Only provision one label.
	const scopes = getWildcardMailDomains(env).filter(pattern => domain.endsWith(pattern.slice(1)));
	if (!scopes.length) return null;
	if (scopes.some(pattern => matchesWildcardDomain(domain, pattern))
		&& address.length <= 254 && emailUtils.getName(address).length <= 64 && verifyUtils.isEmail(address)) {
		return 'wildcard';
	}
	return 'invalid-wildcard';
}

export function isWildcardMailAddress(env, address) {
	return matchMailDomain(env, address) === 'wildcard';
}

export function isMailAddressOnSite(env, address) {
	const match = matchMailDomain(env, address);
	return match === 'exact' || match === 'wildcard';
}

export function resolveMailboxAddress(env, { email, name, domain, enableRandomSubdomain }) {
	if (enableRandomSubdomain !== true) return email;
	const local = email === undefined ? name : emailUtils.getName(email);
	const base = email === undefined ? domain : emailUtils.getDomain(email);
	if (typeof local !== 'string' || !local || typeof base !== 'string' || !base) {
		throw new BizError(t('notEmail'));
	}
	const label = crypto.randomUUID().replaceAll('-', '');
	const address = `${local}@${label}.${base.toLowerCase()}`;
	if (!isWildcardMailAddress(env, address)) throw new BizError(t('notEmailDomain'));
	return address;
}
