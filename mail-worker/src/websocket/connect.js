import { canWatchAllEmail, getWsUser, hasValidWsOrigin } from './auth';
import { ALL_EMAIL_HUB } from './notify';
import constant from '../const/constant';

// 鉴权失败用 WebSocket 关闭码 4401，前端可据此停止重连（浏览器读不到握手阶段的 HTTP 401）。
const CLOSE_UNAUTHORIZED = 4401;
const MAIL_PROTOCOL = 'cloud-mail';

// Worker 入口：先完成 Upgrade，再校验 Origin / 登录态 / 全部邮件权限。
// 失败则发错误信息并以 4401 关闭；成功则转到对应 Durable Object。
// scope=inbox（默认）→ 用户自己的 hub；scope=all-email → 全部邮件共享 hub。
export async function handleWsUpgrade(request, env) {
	if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
		return new Response('Expected WebSocket upgrade', { status: 426 });
	}

	if (!env.ws) {
		return new Response('WebSocket unavailable', { status: 503 });
	}

	const url = new URL(request.url);
	const [protocol, protocolToken] = (request.headers.get('Sec-WebSocket-Protocol') || '').split(',').map(value => value.trim());
	const mailProtocol = protocol === MAIL_PROTOCOL;
	const token = request.headers.get(constant.TOKEN_HEADER) || (mailProtocol ? protocolToken : null);
	const user = await getWsUser(env, token);
	const scope = url.searchParams.get('scope') || 'inbox';

	// Origin 不合法、未登录、无全部邮件权限，一律按 401 用 4401 关掉。
	if (!hasValidWsOrigin(request) || !user?.userId) {
		return rejectUnauthorized(mailProtocol);
	}
	if (scope === 'all-email' && !await canWatchAllEmail(env, user)) {
		return rejectUnauthorized(mailProtocol);
	}

	const hubName = scope === 'all-email' ? ALL_EMAIL_HUB : String(user.userId);
	const stub = env.ws.getByName(hubName);
	const upgrade = new Request('https://mail-ws/connect', request);
	upgrade.headers.delete(constant.TOKEN_HEADER);
	upgrade.headers.delete('Sec-WebSocket-Protocol');
	if (mailProtocol) upgrade.headers.set('Sec-WebSocket-Protocol', MAIL_PROTOCOL);
	return stub.fetch(upgrade);
}

// 先 Upgrade 再告诉客户端失败，关闭码 4401。
function rejectUnauthorized(mailProtocol) {
	const pair = new WebSocketPair();
	const client = pair[0];
	const server = pair[1];
	server.accept();
	try {
		server.send(JSON.stringify({ type: 'error', code: 401 }));
	} catch {
		// ignore
	}
	server.close(CLOSE_UNAUTHORIZED, 'Unauthorized');
	const headers = mailProtocol ? { 'Sec-WebSocket-Protocol': MAIL_PROTOCOL } : {};
	return new Response(null, { status: 101, webSocket: client, headers });
}
