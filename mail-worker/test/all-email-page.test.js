import { env } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import mail from '../src/service/email-service';

const c = { env };

beforeAll(async () => {
	await env.db.exec([
		'CREATE TABLE email (email_id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT, subject TEXT, code TEXT, recipient TEXT, cc TEXT, to_email TEXT, send_email TEXT, type INTEGER DEFAULT 0, status INTEGER DEFAULT 0, message TEXT, unread INTEGER, create_time TEXT, is_del INTEGER DEFAULT 0, text TEXT, content TEXT)',
		'CREATE TABLE user (user_id INTEGER PRIMARY KEY, email TEXT)',
		'CREATE INDEX idx_email_to_email_nocase ON email(to_email COLLATE NOCASE)',
		'CREATE INDEX idx_email_send_email_nocase ON email(send_email COLLATE NOCASE)',
		"INSERT INTO user VALUES (1, 'reader@example.test')",
	].join(';\n'));
});

async function seed(n) {
	await env.db.prepare(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i < ?)
		INSERT INTO email(email_id,user_id,subject,text) SELECT i,1,'Message '||i,'A short preview' FROM seq`).bind(n).run();
}

it.each([10, 20, 50])('returns %i summaries and uses an exclusive cursor even after new arrivals', async size => {
	await seed(size * 2);
	const first = await mail.allEmailPage(c, {size});
	expect(first.list).toHaveLength(size);
	expect(first.hasMore).toBe(true);
	expect(first.list[0]).toMatchObject({emailId: size * 2, listText: 'A short preview', userEmail: 'reader@example.test'});
	for (const key of ['text', 'content', 'attList']) expect(first.list[0]).not.toHaveProperty(key);
	await env.db.prepare("INSERT INTO email(user_id,subject) VALUES(1,'Arrived between pages')").run();
	const last = await mail.allEmailPage(c, {size, beforeId: first.list.at(-1).emailId});
	expect(last.list.map(row => row.emailId)).toEqual(Array.from({length: size}, (_, i) => size - i));
	expect(last.hasMore).toBe(false);
	expect(await mail.allEmailPage(c, {size, throughId: first.list[0].emailId})).toEqual(first);
	expect(await mail.allEmailPage(c, {size, beforeId: 1})).toEqual({list: [], hasMore: false});
});

it('shares owner, address, date, status and literal keyword filters across pages, totals and live updates', async () => {
	const insert = env.db.prepare('INSERT INTO email(user_id,subject,name,send_email,to_email,type,status,is_del,create_time) VALUES(?,?,?,?,?,?,?,?,?)');
	for (const values of [
		[1, 'Keep', 'Sender', 'a@example.test', 'ok@box.test', 0, 0, 1, '2026-12-01'],
		[1, 'Sale 50%', 'Sender', 'a@example.test', 'ok@box.test', 0, 0, 1, '2026-12-01'],
		[1, 'Keep', '促销', 'a@example.test', 'ok@box.test', 0, 0, 1, '2026-12-01'],
		[1, 'Keep', 'Sender', 'No_Reply@box.test', 'ok@box.test', 0, 0, 1, '2026-12-01'],
		[1, 'Keep', 'Sender', 'a@example.test', 'No_Reply@box.test', 0, 0, 1, '2026-12-01'],
		[1, 'Keep', 'Sender', 'a@example.test', 'ok@box.test', 0, 6, 1, '2026-12-01'],
		[2, 'Keep', 'Sender', 'a@example.test', 'ok@box.test', 0, 0, 1, '2026-12-01'],
		[1, 'Keep', 'Sender', 'a@example.test', 'ok@box.test', 0, 0, 1, '2026-11-30'],
		[1, 'Keep', 'Sender', 'a@example.test', 'ok@box.test', 0, 0, 0, '2026-12-01'],
	]) await insert.bind(...values).run();
	const filters = {type: 'delete', searchType: 'user', text: 'READER', accountEmail: 'ok@',
		startDate: '2026-12-01', endDate: '2026-12-02', excludeSubject: '50%', excludeSender: '促销', excludeAddress: 'no_reply'};
	expect((await mail.allEmailPage(c, filters)).list.map(row => row.emailId)).toEqual([1]);
	expect(await mail.allEmailPageCount(c, filters)).toEqual({total: 1});
	expect(await mail.allEmailPageNewest(c, {...filters, afterId: 0})).toEqual({throughId: 9, emailId: 1});
	expect(await mail.allEmailPageNewest(c, {...filters, afterId: 1})).toEqual({throughId: 9, emailId: null});
});

it('loads a default or deep page with one bounded D1 query', async () => {
	await seed(2895);
	for (const beforeId of [0, 43]) {
		const statements = [];
		const db = { prepare(sql) {
			return { bind(...args) {
				const statement = env.db.prepare(sql).bind(...args);
				statements.push(statement);
				return statement;
			} };
		} };
		const result = await mail.allEmailPage({env: {db}}, {beforeId});
		expect(result.list).toHaveLength(10);
		expect(statements).toHaveLength(1);
		const {meta} = await statements[0].all();
		expect(meta.rows_read).toBeLessThanOrEqual(25);
	}
});
