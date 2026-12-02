# Cloud Mail 自建部署

这一目录用同一份网页和后端业务代码构建 Linux 镜像。Postfix 接收 SMTP 邮件，workerd 通过 Miniflare 的本地存储绑定运行现有应用代码。数据库、会话、附件和发信队列默认保存在本机 Docker 卷中。升级镜像时继续挂载原卷。

## 在服务器上启动

需要 Docker Engine 和 Docker Compose 插件。公网邮件投递需要服务器的入站 TCP 25 可达。使用自带的 HTTPS 代理时，还需要让公网访问 TCP 80 和 443。

在仓库根目录运行以下命令。

```sh
cd deploy-linux
cp .env.example .env
chmod 600 .env
mkdir -p tls
```

编辑 `.env`，把示例域名替换成自己的。多个固定域名和通配后缀分别在两个 JSON 数组里逐项填写。

| 配置 | 用途 |
| --- | --- |
| `SITE_HOST` | 网页和移动端使用的域名，例如 `mail.example.com`。 |
| `SMTP_HOSTNAME` | 邮件服务器的主机名，例如 `mx.example.com`。 |
| `MAIL_DOMAINS` | 固定收信域名，例如 `'["example.com"]'`。 |
| `WILDCARD_DOMAINS` | 动态子域名后缀，例如 `'["*.tmp.example.com"]'`。可填 `'[]'`。 |
| `ADMIN_EMAIL` | 管理员地址，域名填在 `MAIL_DOMAINS` 中。 |
| `ADMIN_PASSWORD` | 首次启动时创建管理员所用的密码。登录后的改密在网页里操作。 |
| `JWT_SECRET` | 留空会首次生成并保存在 `mail-data` 卷，用于后续启动。 |

使用自带的 Caddy 自动签发网站证书时，先给 `SITE_HOST` 配好 DNS，再把 `TRUST_PROXY` 设为 `1`，保留 `HTTP_BIND=127.0.0.1`。

```sh
docker compose --profile https up -d --build
docker compose ps
docker compose logs --tail=100 mail
```

容器健康后访问 `https://mail.example.com`，用设置的管理员账号登录。服务器已有 Nginx 或其他 HTTPS 代理时，运行 `docker compose up -d --build`，把网站反代到 `http://127.0.0.1:8080`，保留原始 `Host`，并允许 `/realtime` 的 WebSocket 升级。可信代理应重写 `X-Forwarded-For`，这时可以设 `TRUST_PROXY=1`。本机调试可直接访问 `http://127.0.0.1:8080`。

## 收信 DNS

| 名称 | 类型 | 目标 |
| --- | --- | --- |
| `mail.example.com` | A | 服务器公网 IPv4，供网站使用。 |
| `mx.example.com` | A | 服务器公网 IPv4，作为 MX 目标。在 Cloudflare DNS 上选「仅 DNS」。 |
| `example.com` | MX | `mx.example.com`，例如优先级 `10`。 |
| `*.tmp.example.com` | MX | `mx.example.com`，例如优先级 `10`。 |

只有公网 IPv6 收信已就绪时才添加 MX 主机的 AAAA 记录。动态邮箱仍走原有的建号 API。例如 `code@abc.tmp.example.com` 与 `code@xyz.tmp.example.com` 共用通配 MX。创建邮箱后，可以从一个外部邮箱发测试邮件并用网页或 API 查收。已有 MX 正在为线上服务收信时，先使用独立的测试域名配置这张表。

为 SMTP 开启 STARTTLS 时，把适用于 `SMTP_HOSTNAME` 的证书链和私钥分别放进 `tls/fullchain.pem` 和 `tls/privkey.pem`，然后重启 `mail` 容器。Caddy 自动管理的是网站 HTTPS 证书。

## 发信、转发和识别验证码

- `OUTBOUND_TRANSPORT=postfix` 使用本机持久化的 Postfix 队列发往外部邮箱。直接向外投递还需要出站 TCP 25，实际送达与 PTR、SPF、DKIM 和 IP 信誉有关。网页收到发信成功表示邮件已入本地发送队列。
- `OUTBOUND_TRANSPORT=smtp` 和 `SMTP_URL` 使用现有 SMTP 中继，也用于邮件转发。例子是 `'smtps://user:password@smtp.example.com:465'`。用户名或密码里的保留字符按 URL 规则编码。使用 `smtp://` 时要求 STARTTLS。
- `OUTBOUND_TRANSPORT=resend` 通过原有网页设置选择 Resend 发信，外部邮箱转发仍走本机 Postfix。站内互发沿用原逻辑。Telegram、Webhook、OAuth、Turnstile 和 S3 继续在网页中配置。
- 验证码识别可以配置 `AI_PROVIDER=cloudflare`、`AI_CF_ACCOUNT` 和 `AI_TOKEN`，沿用 Workers AI 的模型。也可以填 `AI_PROVIDER=openai`、`AI_BASE_URL` 和 `AI_MODEL`，使用服务器可访问的 OpenAI 兼容服务，例如本机 Ollama 的 `http://host.docker.internal:11434/v1`。按供应商要求设置 `AI_TOKEN`，并在网页上开启识别。

站内邮箱、角色权限、全部邮件分页和关键词排除、附件、开放 API、移动端协议及定时清理都使用同一份业务代码。定时清理按配置的频率和保留时间执行。服务恢复时会补跑最近一次到期检查。

移动端连接自建实例时使用新的 HTTPS 服务器地址。开放 API 调用沿用原来的路径和请求格式，在自建实例生成对应令牌。

## 升级与备份

保留 `.env`、`tls` 和原 Compose 项目名，在本目录重新运行启动命令即可更新镜像。重建容器会复用既有数据卷。

在备份时短暂停止收信和网站服务，把数据卷和发信队列一起归档。

```sh
umask 077
docker compose stop mail
docker compose run -T --rm --no-deps --entrypoint tar mail -czf - -C / data var/spool/postfix > cloud-mail-data.tar.gz
docker compose start mail
```

`mail-data` 包含数据库、附件、会话和当前签名密钥，`mail-queue` 包含尚待投递的邮件。另行备份 `.env` 和证书私钥。常规升级使用 `docker compose up -d --build`，保留卷。
