import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import rules from '../src/service/mail-cleanup-rule-service';
import emailService from '../src/service/email-service';
import schema from '../../doc/migrations/scheduled-mail-cleanup.sql?raw';
import readWindow from '../../doc/migrations/cleanup-read-window.sql?raw';

const c = { env };
const hour = 3_600_000;
const minute = 60_000;
const date = at => new Date(at).toISOString().slice(0, 19).replace('T', ' ');

beforeAll(async () => {
	await env.db.exec(`
		CREATE TABLE email (email_id INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT, name TEXT, send_email TEXT, to_email TEXT, user_id INTEGER, status INTEGER DEFAULT 0, create_time TEXT DEFAULT '2000-01-01 00:00:00');
		CREATE TABLE user (user_id INTEGER PRIMARY KEY, email TEXT);
		CREATE TABLE setting (auto_clean_exclude TEXT);
		CREATE TABLE attachments (email_id INTEGER, key TEXT);
		CREATE TABLE star (email_id INTEGER);
		INSERT INTO user VALUES (1, 'main@example.test'), (2, 'protected@example.test');
		INSERT INTO setting VALUES ('other@example.test， PROTECTED@example.test ');
	`.trim().replace(/^\s+/gm, ''));
	await env.db.prepare(schema).run();
	await env.db.prepare('CREATE INDEX idx_email_create_time ON email(create_time)').run();
	await env.db.batch(readWindow.split('--> statement-breakpoint').map(statement => env.db.prepare(statement.trim())));
});

async function addRule(filters, intervalHours = 1, enabled = true) {
	const id = crypto.randomUUID();
	await rules.save(c, id, {revision: 0, filters, intervalHours, enabled});
	return (await rules.list(c)).find(rule => rule.id === id);
}

function mail(subject, userId = 1) {
	return env.db.prepare('INSERT INTO email (subject, user_id) VALUES (?, ?)').bind(subject, userId).run();
}

function countMail() {
	return env.db.prepare('SELECT COUNT(*) FROM email').first('COUNT(*)');
}

describe('conditional mail cleanup', () => {
	it('rejects empty, malformed or unrecognized conditions and unsupported schedules', async () => {
		for (const filters of [{}, {subject: '  '}, {minAgeDays: -1}, {toMail: 'typo'}, {type: 'unknown', subject: 'hi'}]) {
			await expect(addRule(filters)).rejects.toMatchObject({code: 400});
			await expect(rules.preview(c, filters)).rejects.toMatchObject({code: 400});
		}
		await expect(addRule({subject: 'hi'}, 2)).rejects.toMatchObject({code: 400});
		for (const minAgeMinutes of [-1, 1.5, '30', null, 3650 * 24 * 60 + 1]) {
			const filters = {subject: 'hi', minAgeMinutes};
			await expect(addRule(filters)).rejects.toMatchObject({code: 400});
			await expect(rules.preview(c, filters)).rejects.toMatchObject({code: 400});
		}
		await expect(addRule({minAgeMinutes: 0})).rejects.toMatchObject({code: 400});
		expect(await rules.list(c)).toEqual([]);
	});

	it.each([1, 6, 24])('waits for the %i-hour slot and deduplicates concurrent and replayed ticks', async hours => {
		const rule = await addRule({subject: 'cleanup'}, hours);
		await mail('cleanup');
		await rules.runDue(c, rule.nextRunAt - hour);
		expect(await countMail()).toBe(1);
		await Promise.all([rules.runDue(c, rule.nextRunAt), rules.runDue(c, rule.nextRunAt)]);
		await mail('cleanup');
		await rules.runDue(c, rule.nextRunAt);
		expect(await countMail()).toBe(1);
		const [record] = await rules.list(c);
		expect(record).toMatchObject({lastRunAt: rule.nextRunAt, lastDeleted: 1, nextRunAt: rule.nextRunAt + hours * hour});
		await rules.runDue(c, record.nextRunAt);
		expect(await countMail()).toBe(0);
	});

	it.each([1, 6, 24])('keeps new mail until it is old enough at a scheduled %i-hour run', async hours => {
		const rule = await addRule({subject: 'receipt', minAgeMinutes: 30}, hours);
		const tick = rule.nextRunAt;
		const insert = env.db.prepare('INSERT INTO email(subject,user_id,create_time) VALUES(?,?,?)');
		for (const [subject, userId, age] of [
			['receipt', 1, 30 * minute],
			['receipt', 1, 30 * minute - 1000],
			['receipt', 1, 1000],
			['receipt', 2, hour],
			['other', 1, hour],
		]) await insert.bind(subject, userId, date(tick - age)).run();
		await env.db.exec("INSERT INTO attachments VALUES (3, 'shared'), (4, 'shared');\nINSERT INTO star VALUES (3);");

		const now = vi.spyOn(Date, 'now').mockReturnValue(tick);
		try {
			expect(await rules.preview(c, rule.filters)).toEqual({total: 1});
		} finally {
			now.mockRestore();
		}
		await rules.runDue(c, tick);
		const ids = async () => (await env.db.prepare('SELECT email_id FROM email ORDER BY email_id').all()).results.map(x => x.email_id);
		expect(await ids()).toEqual([2, 3, 4, 5]);
		for (const table of ['attachments', 'star']) expect(await env.db.prepare(`SELECT email_id FROM ${table} WHERE email_id = 3`).first('email_id')).toBe(3);
		await rules.runDue(c, tick + 30 * minute);
		expect(await ids()).toEqual([2, 3, 4, 5]);
		await rules.runDue(c, tick + hours * hour);
		expect(await ids()).toEqual([4, 5]);
		expect((await env.db.prepare('SELECT email_id FROM attachments').all()).results).toEqual([{email_id: 4}]);
		expect(await env.db.prepare('SELECT email_id FROM star').first('email_id')).toBeNull();
	});

	it('keeps a saved delay when an older client omits it and honors explicit zero and stale revisions', async () => {
		const rule = await addRule({minAgeMinutes: 90});
		const edit = (revision, filters) => rules.save(c, rule.id, {revision, filters, enabled: false, intervalHours: 6});
		await edit(rule.revision, {subject: 'receipt', minAgeDays: 1});
		expect((await rules.list(c))[0].filters).toMatchObject({minAgeDays: 1, minAgeMinutes: 90});
		await expect(edit(rule.revision, {subject: 'receipt', minAgeMinutes: 0})).rejects.toMatchObject({code: 409});
		await edit(rule.revision + 1, {subject: 'receipt', minAgeDays: 1, minAgeMinutes: 0});
		const [updated] = await rules.list(c);
		expect(updated.filters.minAgeDays).toBe(1);
		expect(updated.filters).not.toHaveProperty('minAgeMinutes');
	});

	it('uses the same literal text, age and excluded-owner conditions for preview and execution', async () => {
		const rule = await addRule({subject: '%_!', sendName: 'team', sendEmail: 'notify', toEmail: 'ops', type: 'include', minAgeDays: 2});
		const insert = env.db.prepare('INSERT INTO email(subject, name, send_email, to_email, user_id, create_time) VALUES (?, ?, ?, ?, ?, ?)');
		for (const [subject, sender, owner, ageHours] of [
			['code %_!', 'Team', 1, 50], ['code xyz!', 'Team', 1, 50], ['code %_!', 'Team', 2, 50],
			['code %_!', 'Team', 1, 1], ['code %_!', 'Other', 1, 50],
		]) await insert.bind(subject, sender, 'notify@example.test', 'ops@test.local', owner, date(Date.now() - ageHours * hour)).run();
		await env.db.exec("INSERT INTO attachments VALUES (1, 'shared'), (3, 'shared');\nINSERT INTO star VALUES (1), (3);");
		expect(await rules.preview(c, rule.filters)).toEqual({total: 1});
		expect(await countMail()).toBe(5);
		await rules.runDue(c, rule.nextRunAt);
		expect((await env.db.prepare('SELECT email_id FROM email ORDER BY email_id').all()).results.map(row => row.email_id)).toEqual([2,3,4,5]);
		for (const table of ['attachments', 'star']) expect((await env.db.prepare(`SELECT email_id FROM ${table}`).all()).results).toEqual([{email_id: 3}]);
	});

	it.each([0, 30])('resumes a bounded run with a fixed upper ID and a cutoff of one day plus %i minutes', async minutes => {
		const rule = await addRule({minAgeDays: 1, minAgeMinutes: minutes}, 6);
		await env.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 2100)
			INSERT INTO email(subject, user_id) SELECT 'old', 1 FROM n`).run();
		await env.db.prepare('INSERT INTO email(user_id, create_time) VALUES (1, ?)').bind(date(rule.nextRunAt - 24 * hour - minutes * minute + 1000)).run();
		expect(await rules.runDue(c, rule.nextRunAt)).toBe(true);
		expect((await rules.list(c))[0]).toMatchObject({runAt: rule.nextRunAt, runDeleted: 2000});
		await mail('arrived after the snapshot');
		expect(await rules.runDue(c, rule.nextRunAt + hour)).toBe(false);
		expect(await countMail()).toBe(2);
		expect((await rules.list(c))[0]).toMatchObject({runAt: null, lastDeleted: 2100, nextRunAt: rule.nextRunAt + 6 * hour});
		await rules.runDue(c, rule.nextRunAt + 6 * hour);
		expect(await countMail()).toBe(0);
	});

	it('revisits backdated arrivals, updated matches, completed deliveries and formerly excluded owners', async () => {
		const rule = await addRule({type: 'include', subject: 'target'});
		await mail('keep');
		await mail('target', 2);
		await mail('target');
		await env.db.prepare('UPDATE email SET status = 6 WHERE email_id = 3').run();
		const tick = rule.nextRunAt;
		await rules.runDue(c, tick);
		expect(await countMail()).toBe(3);
		await env.db.prepare("UPDATE email SET subject = 'new target' WHERE email_id = 1").run();
		await env.db.prepare('UPDATE email SET status = 0 WHERE email_id = 3').run();
		await mail('backdated target');
		await rules.runDue(c, tick + hour);
		expect(await countMail()).toBe(1);
		await env.db.prepare("UPDATE setting SET auto_clean_exclude = ''").run();
		await rules.runDue(c, tick + 2 * hour);
		expect(await countMail()).toBe(0);
	});

	it('allows an edited rule to match older mail and rechecks excluded users after login changes', async () => {
		const rule = await addRule({subject: 'initial'});
		await mail('new filter');
		await mail('new filter', 2);
		await rules.runDue(c, rule.nextRunAt);
		await rules.save(c, rule.id, {...rule, filters: {subject: 'new filter'}});
		await rules.runDue(c, rule.nextRunAt + hour);
		expect(await countMail()).toBe(1);
		await env.db.prepare("UPDATE user SET email = 'renamed@example.test' WHERE user_id = 2").run();
		await rules.runDue(c, rule.nextRunAt + 2 * hour);
		expect(await countMail()).toBe(0);
	});

	it('retains a rewind requested between batches of the same run', async () => {
		const rule = await addRule({subject: 'target'});
		await mail('target', 2);
		await env.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 2001)
			INSERT INTO email(subject, user_id) SELECT 'target', 1 FROM n`).run();
		expect(await rules.runDue(c, rule.nextRunAt)).toBe(true);
		await env.db.prepare("UPDATE setting SET auto_clean_exclude = ''").run();
		await rules.runDue(c, rule.nextRunAt);
		expect(await countMail()).toBe(1);
		await rules.runDue(c, rule.nextRunAt + hour);
		expect(await countMail()).toBe(0);
	});

	it('resumes the remaining IDs of an older in-flight deployment before checkpointing', async () => {
		const rule = await addRule({subject: 'target'});
		await env.db.prepare('UPDATE mail_cleanup_rule SET run_at = ?, before_id = 3 WHERE rule_id = ?')
			.bind(rule.nextRunAt, rule.id).run();
		for (let i = 0; i < 3; i++) await mail('target');
		await rules.runDue(c, rule.nextRunAt);
		expect(await env.db.prepare('SELECT email_id FROM email').first('email_id')).toBe(3);
		await rules.runDue(c, rule.nextRunAt + hour);
		expect(await countMail()).toBe(0);
	});

	it.each([0, 30])('bounds repeated substring searches in D1 with a delay of %i minutes', async minutes => {
		const rule = await addRule({subject: 'needle', type: 'include', minAgeMinutes: minutes});
		await env.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 3000)
			INSERT INTO email(subject, user_id) SELECT 'old', 1 FROM n`).run();
		await rules.runDue(c, rule.nextRunAt);
		const insert = env.db.prepare('INSERT INTO email(subject, user_id, create_time) VALUES (?, 1, ?)');
		for (const subject of ['new mail', 'new needle']) await insert.bind(subject, date(rule.nextRunAt + 1000)).run();
		let pageReads = 0;
		const db = {
			prepare: statement => env.db.prepare(statement),
			async batch(statements) {
				const result = await env.db.batch(statements);
				pageReads += result.reduce((sum, statement) => sum + statement.meta.rows_read, 0);
				return result;
			},
		};
		await rules.runDue({env: {db}}, rule.nextRunAt + hour);
		expect(pageReads).toBeLessThan(100);
		expect(await countMail()).toBe(3001);
	});

	it('advances legacy retention across pages and keeps excluded owners and young mail', async () => {
		await env.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 1500)
			INSERT INTO email(subject, user_id) SELECT 'old', 1 + (i % 2) FROM n`).run();
		await env.db.prepare("INSERT INTO email(subject, user_id, create_time) VALUES ('new', 1, CURRENT_TIMESTAMP)").run();
		const settings = {autoCleanDays: 3, autoCleanExclude: 'Protected@example.test'};
		await emailService.autoClean({env, get: () => settings});
		expect(await countMail()).toBe(751);
		expect(await env.db.prepare("SELECT COUNT(*) FROM email WHERE subject = 'old' AND user_id = 1")
			.first('COUNT(*)')).toBe(0);
	});

	it('keeps mail and its star if a pause commits between page selection and the delete transaction', async () => {
		const rule = await addRule({subject: 'race'});
		await mail('race');
		await env.db.prepare('INSERT INTO star VALUES (1)').run();
		const db = {
			prepare: statement => env.db.prepare(statement),
			async batch(statements) {
				await rules.save(c, rule.id, {...rule, enabled: false});
				return env.db.batch(statements);
			},
		};
		expect(await rules.runDue({env: {db}}, rule.nextRunAt)).toBe(false);
		expect(await countMail()).toBe(1);
		expect(await env.db.prepare('SELECT email_id FROM star').first('email_id')).toBe(1);
		expect((await rules.list(c))[0]).toMatchObject({runAt: null, enabled: false, lastRunAt: null});
	});

	it('honors a pause, rejects stale edits and stops a removed rule', async () => {
		const rule = await addRule({subject: 'target'}, 1, false);
		await mail('target');
		await rules.runDue(c, Date.now() + 24 * hour);
		expect(await countMail()).toBe(1);
		await rules.save(c, rule.id, {...rule, enabled: true});
		await expect(rules.save(c, rule.id, {...rule, enabled: true})).rejects.toMatchObject({code: 409});
		const [active] = await rules.list(c);
		await rules.save(c, rule.id, {...active, enabled: false});
		await rules.runDue(c, active.nextRunAt);
		expect(await countMail()).toBe(1);
		await expect(rules.remove(c, rule.id, active.revision)).rejects.toMatchObject({code: 409});
		await rules.remove(c, rule.id, active.revision + 1);
		expect(await rules.list(c)).toEqual([]);
	});
});
