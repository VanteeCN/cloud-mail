import { and, asc, eq, gt, sql } from 'drizzle-orm';
import email from '../entity/email';
import orm from '../entity/orm';
import BizError from '../error/biz-error';
import { t } from '../i18n/i18n';

export const CLEAR_PAGE_SIZE = 500;

export function cleanupPage(c, filters, after) {
	const select = (...bounds) => orm(c).select({ emailId: email.emailId, createTime: email.createTime })
		.from(email).where(and(...filters, ...bounds));
	// The date index also stores the rowid. Two disjoint seeks skip earlier IDs even for a bulk import in one second.
	const query = after
		? select(eq(email.createTime, after.createTime), gt(email.emailId, after.emailId))
			.unionAll(select(gt(email.createTime, after.createTime)))
		: select();
	return query.orderBy(asc(email.createTime), asc(email.emailId)).limit(CLEAR_PAGE_SIZE);
}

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
export function mailDeletionStatements(db, idsJson, ...bindings) {
	const statement = text => db.prepare(text).bind(...bindings);
	// Avoid expanding every ID to probe an empty child table. EXISTS stops at its first row.
	const childIds = table => `SELECT value FROM json_each(CASE WHEN EXISTS (SELECT 1 FROM ${table}) THEN ${idsJson} END)`;
	const attachmentIds = childIds('attachments');
	return [
		statement(`SELECT DISTINCT key FROM attachments WHERE email_id IN (${attachmentIds})`),
		statement(`DELETE FROM attachments WHERE email_id IN (${attachmentIds})`),
		statement(`DELETE FROM star WHERE email_id IN (${childIds('star')})`),
		statement(`DELETE FROM email WHERE email_id IN (SELECT value FROM json_each(${idsJson}))`),
	];
}
