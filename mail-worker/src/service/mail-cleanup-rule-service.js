import { and, count, gte, lt, lte, ne, sql } from 'drizzle-orm';
import orm from '../entity/orm';
import email from '../entity/email';
import { emailConst } from '../const/entity-const';
import BizError from '../error/biz-error';
import { t } from '../i18n/i18n';
import { CLEAR_PAGE_SIZE, cleanupPage, clearTextFilters, mailDeletionStatements } from '../lib/mail-cleanup';
import attService from './att-service';

const HOUR = 3_600_000;
const MINUTES_PER_DAY = 24 * 60;
const PAGE_BUDGET = 4;
const intervals = [1, 6, 24];
const textFields = ['subject', 'sendName', 'sendEmail', 'toEmail'];
const ruleColumns = `rule_id AS id, revision, filters, interval_hours AS intervalHours, enabled,
	next_run_at AS nextRunAt, run_at AS runAt, before_id AS beforeId, run_deleted AS runDeleted,
	last_run_at AS lastRunAt, last_deleted AS lastDeleted`;

function invalid() {
	return new BizError(t('invalidClearFilters'), 400);
}

function normalizeFilters(input, previousMinutes = 0) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
	if (Object.keys(input).some(key => ![...textFields, 'type', 'minAgeDays', 'minAgeMinutes'].includes(key))) throw invalid();
	const { type = 'eq', minAgeDays = 0, minAgeMinutes = previousMinutes } = input;
	if (!['eq', 'left', 'include'].includes(type) || !Number.isInteger(minAgeDays) || minAgeDays < 0 || minAgeDays > 3650) throw invalid();
	if (!Number.isInteger(minAgeMinutes) || minAgeMinutes < 0 || minAgeMinutes > 3650 * MINUTES_PER_DAY) throw invalid();
	const filters = { type, minAgeDays };
	if (minAgeMinutes) filters.minAgeMinutes = minAgeMinutes;
	for (const key of textFields) {
		const value = input[key] ?? '';
		if (typeof value !== 'string' || value.length > 256) throw invalid();
		filters[key] = value.trim();
	}
	if (!minAgeDays && !minAgeMinutes && !textFields.some(key => filters[key])) throw new BizError(t('emptyCleanupRule'), 400);
	return filters;
}

function cutoffAt(filters, at) {
	const minutes = filters.minAgeDays * MINUTES_PER_DAY + (filters.minAgeMinutes ?? 0);
	return new Date(at - minutes * 60_000).toISOString().slice(0, 19).replace('T', ' ');
}

function conditions(filters, cutoff) {
	// Split the existing protection list into indexed user logins inside the same transaction as deletion.
	const protectedUsers = sql`SELECT user_id FROM user WHERE email COLLATE NOCASE IN (
		SELECT trim(value, char(9,10,11,12,13,32)) FROM setting,
			json_each(replace(json_array(replace(auto_clean_exclude, '，', ',')), ',', '","'))
		WHERE auto_clean_exclude <> '')`;
	return [...clearTextFilters(filters), lte(email.createTime, cutoff), ne(email.status, emailConst.status.SAVING),
		sql`${email.userId} NOT IN (${protectedUsers})`];
}

function nextSlot(at, hours) {
	const period = hours * HOUR;
	return (Math.floor(at / period) + 1) * period;
}

function checkRevision(id, revision) {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
		!Number.isSafeInteger(revision) || revision < 0) throw invalid();
}

function checkWrite(result) {
	if (!result.meta.changes) throw new BizError(t('cleanupRuleChanged'), 409);
}

async function runPage(c, rule, tick) {
	const db = c.env.db;
	const filters = normalizeFilters(JSON.parse(rule.filters));
	if (!intervals.includes(rule.intervalHours)) throw invalid();
	const cutoff = cutoffAt(filters, rule.runAt ?? tick);
	if (rule.runAt === null) {
		if (rule.scanFrom !== null) {
			// An empty indexed date range can finish atomically without opening a deletion batch.
			const idle = await db.prepare(`UPDATE mail_cleanup_rule SET last_run_at = ?, last_deleted = 0, next_run_at = ?
				WHERE rule_id = ? AND revision = ? AND enabled = 1 AND run_at IS NULL AND next_run_at <= ?
				  AND scan_from IS NOT NULL AND NOT EXISTS (
					SELECT 1 FROM email WHERE create_time BETWEEN mail_cleanup_rule.scan_from AND ?
				  )`).bind(tick, nextSlot(tick, rule.intervalHours), rule.id, rule.revision, tick, cutoff).run();
			if (idle.meta.changes) return false;
		}
		const started = await db.prepare(`UPDATE mail_cleanup_rule SET run_at = ?, page_time = NULL,
			next_scan_from = min(?, strftime('%Y-%m-%d %H:00:00', 'now')),
			(before_id, snapshot_before_id) = (SELECT COALESCE(MAX(email_id), 0) + 1, COALESCE(MAX(email_id), 0) + 1 FROM email)
			WHERE rule_id = ? AND revision = ? AND enabled = 1 AND run_at IS NULL AND next_run_at <= ?
			RETURNING before_id, scan_from`).bind(tick, cutoff, rule.id, rule.revision, tick).first();
		if (!started) return false;
		rule.runAt = tick;
		rule.beforeId = started.before_id;
		rule.snapshotBeforeId = started.before_id;
		rule.scanFrom = started.scan_from;
		rule.pageTime = null;
	}

	// An in-flight run from an older release already excluded everything above its ID cursor.
	const ceiling = rule.snapshotBeforeId ?? rule.beforeId;
	const after = rule.pageTime === null ? null : {createTime: rule.pageTime, emailId: rule.beforeId};
	const bounds = [lt(email.emailId, ceiling), ...conditions(filters, cutoff)];
	if (!after && rule.scanFrom !== null) bounds.push(gte(email.createTime, rule.scanFrom));
	const candidates = cleanupPage(c, bounds, after).toSQL();
	const guard = 'rule_id = ? AND revision = ? AND enabled = 1 AND run_at = ? AND before_id = ?';
	const state = [rule.id, rule.revision, rule.runAt, rule.beforeId];

	// The ID list is private to this transaction. A concurrent edit, pause or replay fails the guard.
	const selectPage = db.prepare(`UPDATE mail_cleanup_rule SET snapshot_before_id = ?, (page_ids, page_time) =
		(SELECT json_group_array(email_id), MAX(create_time) FROM (${candidates.sql})) WHERE ${guard}`)
		.bind(ceiling, ...candidates.params, ...state);
	const idsJson = `(SELECT page_ids FROM mail_cleanup_rule WHERE ${guard})`;
	const advance = db.prepare(`UPDATE mail_cleanup_rule SET run_deleted = run_deleted + json_array_length(page_ids),
		before_id = CASE WHEN json_array_length(page_ids) = ? THEN json_extract(page_ids, '$[#-1]') ELSE 0 END,
		page_ids = '[]' WHERE ${guard} RETURNING before_id, page_time`).bind(CLEAR_PAGE_SIZE, ...state);
	const finish = db.prepare(`UPDATE mail_cleanup_rule SET last_deleted = run_deleted, last_run_at = run_at,
		run_deleted = 0, run_at = NULL, before_id = NULL, next_run_at = ?,
		scan_from = next_scan_from, snapshot_before_id = NULL, page_time = NULL
		WHERE rule_id = ? AND revision = ? AND run_at = ? AND before_id = 0`)
		.bind(nextSlot(Math.max(tick, rule.runAt), rule.intervalHours), rule.id, rule.revision, rule.runAt);
	const [, attachments, , , , progress] = await db.batch([
		selectPage, ...mailDeletionStatements(db, idsJson, ...state), advance, finish,
	]);
	await attService.removeUnreferencedFiles(c, attachments.results.map(row => row.key));
	rule.snapshotBeforeId = ceiling;
	rule.beforeId = progress.results[0]?.before_id;
	rule.pageTime = progress.results[0]?.page_time;
	return !!rule.beforeId;
}

export default {
	async list(c) {
		const { results } = await c.env.db.prepare(`SELECT ${ruleColumns} FROM mail_cleanup_rule ORDER BY rowid`).all();
		return results.map(({ beforeId, ...row }) => ({ ...row, filters: JSON.parse(row.filters), enabled: !!row.enabled }));
	},

	async preview(c, input) {
		const filters = normalizeFilters(input);
		return orm(c).select({ total: count() }).from(email).where(and(...conditions(filters, cutoffAt(filters, Date.now())))).get();
	},

	async save(c, id, input) {
		const { revision, filters, intervalHours, enabled } = input || {};
		checkRevision(id, revision);
		if (!intervals.includes(intervalHours) || typeof enabled !== 'boolean') throw invalid();
		const db = c.env.db;
		// Older clients can edit or pause a rule without sending the minute field. Only an explicit zero clears its delay.
		let previousMinutes = 0;
		if (revision > 0 && filters && !Object.hasOwn(filters, 'minAgeMinutes')) {
			previousMinutes = await db.prepare(`SELECT json_extract(filters, '$.minAgeMinutes') AS minutes
				FROM mail_cleanup_rule WHERE rule_id = ? AND revision = ?`).bind(id, revision).first('minutes') ?? 0;
		}
		const data = [
			JSON.stringify(normalizeFilters(filters, previousMinutes)), intervalHours, Number(enabled),
			enabled ? nextSlot(Date.now(), intervalHours) : null,
		];
		const result = revision === 0
			? await db.prepare(`INSERT INTO mail_cleanup_rule (filters, interval_hours, enabled, next_run_at, rule_id)
				VALUES (?, ?, ?, ?, ?) ON CONFLICT(rule_id) DO NOTHING`).bind(...data, id).run()
			: await db.prepare(`UPDATE mail_cleanup_rule SET filters = ?, interval_hours = ?, enabled = ?, next_run_at = ?,
				revision = revision + 1, run_at = NULL, before_id = NULL, run_deleted = 0
				WHERE rule_id = ? AND revision = ?`).bind(...data, id, revision).run();
		checkWrite(result);
	},

	async remove(c, id, revision) {
		checkRevision(id, revision);
		checkWrite(await c.env.db.prepare('DELETE FROM mail_cleanup_rule WHERE rule_id = ? AND revision = ?').bind(id, revision).run());
	},

	async runDue(c, tick) {
		const { results: due } = await c.env.db.prepare(`SELECT ${ruleColumns}, scan_from AS scanFrom,
			snapshot_before_id AS snapshotBeforeId, page_time AS pageTime FROM mail_cleanup_rule
			WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at, rowid LIMIT ?`).bind(tick, PAGE_BUDGET).all();
		if (!due.length) return false;
		let failure;
		for (let page = 0; page < PAGE_BUDGET && due.length; page++) {
			const rule = due.shift();
			try {
				if (await runPage(c, rule, tick)) due.push(rule);
			} catch (error) {
				console.error('Scheduled mail cleanup failed', rule.id, error);
				failure = error;
			}
		}
		if (failure) throw failure;
		return due.length > 0 || !!await c.env.db.prepare(`SELECT 1 FROM mail_cleanup_rule
			WHERE enabled = 1 AND next_run_at <= ? LIMIT 1`).bind(tick).first();
	},
};
