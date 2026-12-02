import app from '../hono/hono';
import emailService from '../service/email-service';
import mailCleanupRules from '../service/mail-cleanup-rule-service';
import result from '../model/result';

app.get('/allEmail/page', async c => c.json(result.ok(await emailService.allEmailPage(c, c.req.query()))));
app.get('/allEmail/page/count', async c => c.json(result.ok(await emailService.allEmailPageCount(c, c.req.query()))));
app.get('/allEmail/page/newest', async c => c.json(result.ok(await emailService.allEmailPageNewest(c, c.req.query()))));
app.get('/allEmail/page/detail', async c => c.json(result.ok(await emailService.allEmailPageDetail(c, c.req.query()))));

app.get('/allEmail/detail', async (c) => {
	return c.json(result.ok(await emailService.detail(c, c.req.query(), null, true)));
});

app.get('/allEmail/list', async (c) => {
	const data = await emailService.allList(c, c.req.query());
	return c.json(result.ok(data));
})

app.delete('/allEmail/delete', async (c) => {
	const list = await emailService.physicsDelete(c, c.req.query());
	return c.json(result.ok(list));
})

app.delete('/allEmail/batchDelete', async (c) => {
	await emailService.batchDelete(c, c.req.query());
	return c.json(result.ok());
})

app.post('/allEmail/batchDelete', async (c) => {
	const page = await emailService.batchDelete(c, await c.req.json(), true);
	return c.json(result.ok(page));
})

app.get('/allEmail/latest', async (c) => {
	const list = await emailService.allEmailLatest(c, c.req.query());
	return c.json(result.ok(list));
})

app.get('/allEmail/cleanupRules', async c => c.json(result.ok(await mailCleanupRules.list(c))));

app.post('/allEmail/cleanupRules/preview', async c =>
	c.json(result.ok(await mailCleanupRules.preview(c, await c.req.json()))));

app.put('/allEmail/cleanupRules/:id', async c => {
	await mailCleanupRules.save(c, c.req.param('id'), await c.req.json());
	return c.json(result.ok());
});

app.delete('/allEmail/cleanupRules/:id', async c => {
	await mailCleanupRules.remove(c, c.req.param('id'), Number(c.req.query('revision')));
	return c.json(result.ok());
});
