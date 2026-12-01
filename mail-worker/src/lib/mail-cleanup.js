import { sql } from 'drizzle-orm';
import email from '../entity/email';
import BizError from '../error/biz-error';
import { t } from '../i18n/i18n';

export const CLEAR_PAGE_SIZE = 500;

export function clearTextFilters({ sendName, subject, sendEmail, toEmail, type = 'eq' }) {
	if (!['eq', 'left', 'include'].includes(type)) throw new BizError(t('invalidClearFilters'), 400);
	const filters = [];
	for (const [value, column] of [[sendName, email.name], [subject, email.subject], [sendEmail, email.sendEmail], [toEmail, email.toEmail]]) {
		if (value == null || value === '') continue;
		if (typeof value !== 'string') throw new BizError(t('invalidClearFilters'), 400);
		if (!value.trim()) continue;
		const literal = value.replace(/[!%_]/g, '!$&');
		const pattern = (type === 'include' ? '%' : '') + literal + (type === 'eq' ? '' : '%');
		filters.push(sql`${column} LIKE ${pattern} ESCAPE '!'`);
	}
	return filters;
}

// All statements use the same fixed set of IDs inside one D1 transaction.
export function mailDeletionStatements(db, idSet, ...bindings) {
	const statement = text => db.prepare(text).bind(...bindings);
	return [
		statement(`SELECT DISTINCT key FROM attachments WHERE email_id IN (${idSet})`),
		statement(`DELETE FROM attachments WHERE email_id IN (${idSet})`),
		statement(`DELETE FROM star WHERE email_id IN (${idSet})`),
		statement(`DELETE FROM email WHERE email_id IN (${idSet})`),
	];
}
