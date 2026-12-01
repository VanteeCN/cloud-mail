# 使用 Amazon SES 接收通配子域名的邮件

此 Lambda 从 S3 读取 SES 保存的原始邮件，并根据 SMTP 信封收件地址投递到 Cloud Mail。示例中，`code@abc.tmp.example.com` 是动态邮箱，`tmp.example.com` 是固定后缀。

## AWS 配置

1. 在 [支持收信的 AWS 区域](https://docs.aws.amazon.com/general/latest/gr/ses.html#ses_region) 中打开 SES。验证 `tmp.example.com` 域名身份，并根据 SES 控制台的要求添加验证记录。Cloudflare 上的验证 CNAME 使用 **DNS only**。S3 桶与 Lambda 都使用同一个 AWS 区域。[SES 域名验证](https://docs.aws.amazon.com/ses/latest/dg/receiving-email-verification.html)
2. 创建私有 S3 桶，用 `cloud-mail/` 作为这条规则的对象前缀。给 SES 当前收信规则授予该前缀的 `s3:PutObject`，给 Lambda 执行角色授予该前缀的 `s3:GetObject`。S3 可以保留默认的服务端加密。SES 存储动作的 **Message encryption** 选项保持关闭，这个选项会在上传前另行加密邮件内容。[SES 收信权限](https://docs.aws.amazon.com/ses/latest/dg/receiving-email-permissions.html) · [S3 存储动作](https://docs.aws.amazon.com/ses/latest/dg/receiving-email-action-s3.html)
3. 创建 Lambda 函数，选择 **Node.js 24.x**，处理程序设为 `index.handler`，将同目录的 `index.mjs` 放在函数代码根目录。Lambda 运行时已包含 AWS SDK for JavaScript v3。可以用 512 MB 内存和 2 分钟超时起步，再根据含附件或多收件人的投递耗时调整。[Lambda Node.js 运行时](https://docs.aws.amazon.com/lambda/latest/dg/lambda-nodejs.html)
4. 在 SES 当前激活的收信规则集中增加一条规则。收件条件填 **`.tmp.example.com`**，开头的点表示匹配它的子域名。在同一条规则中依次添加 **Deliver to S3 bucket** 和 **Invoke Lambda function**。S3 动作选择上面的桶和前缀，Lambda 动作的调用方式选择 **Event**。允许 `ses.amazonaws.com` 调用这个函数，将权限限制到这条收信规则和你的 AWS 账户。[收件条件](https://docs.aws.amazon.com/ses/latest/dg/receiving-email-receipt-rules-console-walkthrough.html) · [Lambda 收信动作](https://docs.aws.amazon.com/ses/latest/dg/receiving-email-action-lambda.html)

在 Lambda 的环境变量中填写以下配置。

| 变量 | 要填的内容 |
| --- | --- |
| `WILDCARD_SES_BUCKET` | 第 2 步的私有 S3 桶名 |
| `WILDCARD_SES_PREFIX` | SES 动作中的对象前缀，例如 `cloud-mail/`，两处值一致 |
| `WILDCARD_SES_DOMAIN` | 不带星号和开头的点的固定后缀，例如 `tmp.example.com` |
| `WILDCARD_INBOUND_URL` | 完整的 Cloud Mail HTTPS 入口，例如 `https://mail.example.com/api/inbound/wildcard` |
| `WILDCARD_INBOUND_TOKEN` | 与 Cloud Mail Worker 的同名 Secret 一致 |

## Cloudflare DNS

在 `example.com` 的 DNS 里添加一条 **MX** 记录，名称填 `*.tmp`，邮件服务器填该 AWS 区域的 SES 收信端点，例如美国东部（弗吉尼亚北部）是 `inbound-smtp.us-east-1.amazonaws.com`，优先级可填 `10`。先确认 Worker 的通配邮箱功能已配置，再用一个已创建的测试地址验证收信。[各区域的 SES 收信端点](https://docs.aws.amazon.com/general/latest/gr/ses.html#ses_region) · [Cloudflare 通配 DNS](https://developers.cloudflare.com/dns/manage-dns-records/reference/wildcard-dns-records/)

## 失败与重试

Lambda 只处理 SES 信封收件地址中恰好多一层子域名的地址，例如 `code@abc.tmp.example.com`。Cloud Mail 返回成功或已处理时结束本次投递。Cloud Mail 返回 `422` 时，当前收件地址无法投递，例如邮箱尚未创建。其他响应或连接失败会让 Lambda 报错，交给 Lambda 的异步重试。可以为函数配置 **On-failure destination**，在重试耗尽后保留失败事件并配合 S3 原始邮件排查。[Lambda 异步错误处理](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html)

SES 先收信并写入 S3，再异步投递给 Cloud Mail。超过 Cloud Mail 的 25 MiB 限制的邮件仍可能已保存在 S3。为新桶设置适合业务的保留期。函数使用 SES 生成的投递 ID，使 Cloud Mail 可以识别对同一个收件地址的重复投递。
