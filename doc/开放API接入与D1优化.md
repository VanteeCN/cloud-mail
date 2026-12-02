# 开放 API 接入与 D1 读取优化

外部应用可以沿用现有的建号请求。查信优先传单个邮箱的完整地址。部署支持 `toEmailMatch` 的 Worker 后，需要按字面匹配地址里的 `_` 或 `%` 时，再给请求加上这个字段。

两个接口都用 `POST` 发送 JSON。请求头用 `Content-Type: application/json` 和 `Authorization: <开放 API 令牌>`，在 `Authorization` 中直接填现有令牌。用响应体的 `code === 200` 判断业务成功。

## `/api/public/addUser` 建号

服务端创建账户时已经按邮箱索引关联 `user_id`，调用方沿用现有的 `list` 请求体。下面的地址请替换为已配置的收信地址。

```json
{
  "list": [{ "email": "code_1@abc.tmp.example.com" }]
}
```

- 整批都指定固定地址时，成功响应的 `data` 为 `null`。保存请求里的 `list[i].email`。
- 批次中有任意一项启用 `enableRandomSubdomain` 时，成功响应的 `data.list` 按请求顺序给出本批所有实际地址。保存对应的 `data.list[i].email`，并用它投递和查信。 [随机子域名建号参数](通配子域名收信.md#通过-api-创建邮箱)

同一个收信任务建好邮箱后，轮询期间复用这个地址。确实要创建多个用户时，可以把多个条目放在一次请求的 `list` 中。

## `/api/public/emailList` 查信

| 外部应用当前怎么查 | 部署后的调用方式 |
| --- | --- |
| `toEmail` 已经是完整地址，且不含 `_` 或 `%` | 沿用现有请求，服务端自动切到等值查询。 |
| 查单个邮箱，地址里包含字面上的 `_` 或 `%` | 原样传完整地址，并加上 `"toEmailMatch": "exact"`。 |
| 本次任务只查一个邮箱，但传的是通配符或省略了 `toEmail` | 改用建号时保存的实际地址，并加上 `"toEmailMatch": "exact"`。 |
| 业务需要按通配符查多个邮箱 | 保留原查询，并省略 `toEmailMatch`。`%` 匹配任意长度，`_` 匹配单个字符。 |

只取指定邮箱最新一封时，可以这样发送请求体。

```json
{
  "toEmail": "code_1@abc.tmp.example.com",
  "toEmailMatch": "exact",
  "size": 1
}
```

精确匹配忽略大小写，要求 `toEmail` 是格式有效的完整地址，否则响应体返回 `code: 400`。成功时 `data` 是邮件数组，`[]` 表示本次无匹配。查信默认从第一页按邮件 ID 降序返回。要等特定邮件，可以沿用现有的主题、发件人等筛选条件，并按业务需要设置 `size`。

等值查询复用已有的收件地址索引，以减少 D1 扫描行数。`size` 控制返回封数，实际扫描量还取决于筛选条件和分页。 [Cloudflare D1 索引与扫描行数](https://developers.cloudflare.com/d1/best-practices/use-indexes/)

## 轮询与上线验证

1. 每个收信任务只保留一个查信轮询，上一请求结束后再安排下一次。收到目标邮件或达到任务超时就停止。业务允许时，未收到邮件可以逐步拉长轮询间隔，以减少 HTTP 请求数。
2. 部署 Worker 后，用包含 `_` 的测试邮箱先查一次空收件箱，再投递一封测试邮件。确认外部应用用精确查询能读回这封邮件。
3. 在 Cloudflare 的 D1 指标中按可比时段查看查信 SQL，比较 `读取行数 ÷ 执行次数`。分别看收件地址用 `=` 和用 `LIKE` 的查询，确认精确查询的每次读取量和剩余的通配符流量。HTTP 请求数从外部应用的日志核对。 [Cloudflare D1 查询指标](https://developers.cloudflare.com/d1/observability/metrics-analytics/)

## 定时清理的读取量

“主题包含”等子串条件第一次执行时会检查符合保留天数的存量邮件。后续轮次从上次检查的邮件时间继续，空时间段只查时间索引。补录旧邮件、修改匹配字段和调整排除用户时，相关历史邮件会重新参与匹配。管理界面的“预览”统计当前所有匹配邮件。

从已启用定时清理的旧版本升级时，先给现有 D1 应用迁移，再发布 Worker。迁移文件中的四个新增列可以通过 `PRAGMA table_info(mail_cleanup_rule)` 核对，只执行尚缺的列和文件中的索引、触发器。新安装由项目初始化程序完成。[清理进度与索引迁移](migrations/cleanup-read-window.sql)
