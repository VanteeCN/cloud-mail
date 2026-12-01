import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import rules from '../src/service/mail-cleanup-rule-service';
import schema from '../../doc/migrations/scheduled-mail-cleanup.sql?raw';

const c = { env };
const hour = 3_600_000;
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

	it('resumes a bounded run with a fixed upper ID and age cutoff', async () => {
		const rule = await addRule({minAgeDays: 1}, 6);
		await env.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 2100)
			INSERT INTO email(subject, user_id) SELECT 'old', 1 FROM n`).run();
		await env.db.prepare('INSERT INTO email(user_id, create_time) VALUES (1, ?)').bind(date(rule.nextRunAt - 24 * hour + 1000)).run();
		expect(await rules.runDue(c, rule.nextRunAt)).toBe(true);
		expect((await rules.list(c))[0]).toMatchObject({runAt: rule.nextRunAt, runDeleted: 2000});
		await mail('arrived after the snapshot');
		expect(await rules.runDue(c, rule.nextRunAt + hour)).toBe(false);
		expect(await countMail()).toBe(2);
		expect((await rules.list(c))[0]).toMatchObject({runAt: null, lastDeleted: 2100, nextRunAt: rule.nextRunAt + 6 * hour});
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
