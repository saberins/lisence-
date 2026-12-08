# License 设备授权

## 本地演示

使用 Node.js 24，在项目目录运行 `node server.mjs`，打开 [授权工作台](http://127.0.0.1:5086/)。演示模式不需要飞书凭据，申请和演示文件保存在本地 SQLite 的独立演示范围中。

1. 以「申请人」新建申请，手动填写设备名称、ProcessorID、SerialNumber 和 UUID。系统自动生成设备数据码。选择产品与授权人，设置生效日期、时间和期限，再点击「申请」。
2. 打开侧栏「授权消息」进入[设备授权卡片模拟器](http://127.0.0.1:5086/review-inbox)。主授权人视角显示待审卡片，申请人视角显示发放与到期预警卡片。可切到备选授权人身份，从工作台打开指派给自己的待审记录。设置 `LICENSE_NOTIFY_BACKUP_REVIEW=1` 后，新提交的申请也为备选授权人生成独立待审卡片。
3. 切回「申请人」，从工作台或详情下载同一份 UTF-8 `.txt` 文件。详情可为「分享接收人」生成链接。切换到接收人或其他成员以核对权限。
4. 示例包含待审核、临期、已到期和永久记录。申请人可以从工作台或卡片打开同一条预警，并重新申请。原预警在关联的新授权成功发放后从工作台清除，旧卡片链接会显示「已重新授权」。主授权人可以在工作台只读查看企业预警。

运行 `node --test test.mjs` 验证身份、权限、提交、审批、下载、分享、通知重试和到期预警。运行 `node build.mjs` 可构建 Sites Worker 演示产物。

模拟器读取本地申请生成的通知，自动展示申请的最新状态。预览和飞书机器人共用 `cards/device-authorization-notice.json` 卡片模板。

## 飞书企业应用部署

将 Node 服务部署在公司控制的 HTTPS 域名根路径。服务监听本机回环地址，由反向代理转发。保留并备份 `LICENSE_DB` 指向的 SQLite 数据库，其中包含申请、演示文件、分享链接和通知投递记录。

1. 创建企业自建应用，启用「网页应用」和「机器人」。将桌面、移动工作台主页设为公司的 HTTPS 应用根路径，登记该域名为网页应用可信域名，并添加 OAuth 回调 `https://公司域名/auth/feishu/callback`。设置应用可用成员范围并按企业流程发布。 [网页应用配置](https://open.feishu.cn/document/embed-web-app-into-feishu-workbench/step-1-create-and-configure-an-app) [客户端内免登](https://open.feishu.cn/document/client-docs/build-login-free-system-)
2. 配置应用机器人以应用身份发消息的权限 `im:message:send_as_bot`，确保授权人和申请人在机器人可用范围内。按需配置返回邮箱的权限。 [飞书消息 API](https://open.feishu.cn/document/server-docs/im-v1/message/create)
3. 将下列配置写入服务器环境。应用密钥和会话密钥应由服务器的机密配置注入。 [飞书访问凭证](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token)

| 变量 | 用途 |
| --- | --- |
| `LICENSE_PRODUCTION`, `LICENSE_AUTH_PROVIDER` | 分别设为 `1`、`feishu` |
| `FEISHU_PUBLIC_ORIGIN` | 公司 HTTPS 应用源，例如 `https://work.example.com` |
| `FEISHU_APP_ID`, `FEISHU_APP_SECRET`, `FEISHU_TENANT_KEY` | 自建应用凭证和公司租户标识 |
| `LICENSE_SESSION_SECRET` | 至少 32 字符的独立随机会话密钥 |
| `LICENSE_REVIEW_RECIPIENTS` | 至少两位授权人的本应用 Open ID 和姓名，例如 `{"ou_example_primary":"周宁","ou_example_backup":"许晨"}` |
| `LICENSE_PRIMARY_REVIEWERS` | 企业级主授权人的 Open ID 列表，使用逗号分隔。人员须在授权人名单内，可只读查看本租户的全部到期预警。申请详情和审批权限由每单指派决定 |
| `LICENSE_NOTIFY_BACKUP_REVIEW` | 设为 `1` 可同时发送独立的备选待审卡片，默认仅通知本单主授权人 |
| `LICENSE_EMAIL_DOMAIN`, `FEISHU_AUTH_SCOPES` | 可选公司邮箱域名及空格分隔的授权范围。缺少邮箱时由员工填入联系邮箱 |
| `LICENSE_SHARE_MEMBERS` | 可选分享成员名单，格式同授权人名单。使用名单时由公司维护应用可用人员。默认可选择已登录过本应用的同租户成员 |
| `LICENSE_SHARE_DAYS` | 分享链接有效天数，默认 7 天 |
| `LICENSE_DB`, `LICENSE_PORT` | 可选数据库文件和监听端口，默认 `data/company.db` 和 `5086` |

4. 使用 `node server.mjs` 持续运行。应用在企业飞书内尝试免登，也支持 OAuth 登录。通知失败按同一事件和收件人重试，同一投递沿用稳定的飞书去重标识。超出重试窗口或次数后，`device_deliveries` 保留失败状态与错误。企业联调时，分别在飞书桌面端和移动端验证工作台、机器人消息直达、下载及指定账号分享。

主、备授权人按申请单中的指派从提交后即可审批。发放期间只允许一个请求持有申请单的发放权。成功后双方都能查看实际批准人和批准时间。发生文件生成或保存错误时，申请回到待审核。若服务进程中断，发放占用最多在两分钟后自动失效。到期预警由服务每分钟扫描，同一次预警只向原申请人投递一张飞书单聊卡片。永久授权无需预警。

**待确认的业务规则**。三项设备标识暂校验非空和 128 字上限，数据码按三项去除首尾空白的值生成稳定哈希。历史申请保留提交时的原始字段和数据码。授权使用北京时间，到期日是有效期最后一天，预警显示在应用首页。发放文件使用演示格式，正式 License 生成规则可在 `license-generator.mjs` 接入。旧工作流的历史记录留在原数据范围内，迁移需先核对旧账号与本应用 Open ID 的映射。

## 旧版工作流参考

以下规则适用于原有非飞书正式部署。通过飞书部署或本地默认启动时使用上文的设备授权流程。

## 使用规则

- 填写申请人姓名和项目全名，选择申请接收人，并勾选超控平台、总控平台或 Magic AI，可多选。
- 申请人可在已有授权的详情中点击「重新申请」，使用新建申请表提交并自动关联原申请。新授权签发后，原授权退出工作台的到期提醒，历史可在「申请记录」查看。
- 申请进入站内待审核列表。个人接收人可在「待我审核」查看。正式部署可以配置 `LICENSE_REVIEW_RECIPIENTS`，格式为接收人账号和显示名的 JSON 对象，例如 `{"review@example.com":"授权审核员"}`。飞书账号键也可使用 `feishu:` 加本应用中的 Open ID。将已获得授权的管理员加入接收人名录。
- 可从工作台打开「授权消息」，也可直接打开 `/review-inbox`。填写申请后点击「提交」即可发送。「申请人消息」展示本人提交和签发通知，「授权人消息」展示发给本人或授权管理组的新申请，以及本人签发并下发的记录。体验模式可在顶部切换两个视角。通过卡片或底部入口进入申请中心时，页面维持来源视角及其相应权限。
- 飞书 JSON 2.0 卡片源文件为 `cards/authorization-review.json`。`review-inbox.mjs` 使用实际申请数据填充卡片。当前卡片由独立消息页呈现，飞书账号推送需要后续接入企业应用机器人。
- 申请人可输入生效天数或选择到期日，另一项会自动计算，生效日计为第 1 天。也可申请永久授权。管理员填写授权编号并确认签发后，系统会自动生成 License 文件，申请人可在「申请记录」或详情中下载。当前生成器 `license-generator.mjs` 输出带演示标记的 `.lic` 文件，用于验证流程。正式接入时可替换生成模块，返回文件名、文件字节及是否为演示文件。
- 以中国标准时间计算日期。有到期日的已签发授权在实际到期日前一个自然月提醒。上月没有对应日期时，取上月最后一天。例如 2027 年 3 月 31 日到期，2027 年 2 月 28 日开始提醒。到期日为授权有效的最后一天。若登记签发时已进入提醒周期，后台下一次扫描会处理。每份签发记录在同一到期日对应一条提醒。

## 运行公司版

将 `LICENSE_PRODUCTION` 设为 `1`。提醒邮件默认使用 Resend，设置 `RESEND_API_KEY` 和已验证发件地址 `REMINDER_FROM`。可选的 `LICENSE_APP_URL` 会写入邮件，便于申请人打开原申请详情并重新申请。邮件服务成功受理后会记录消息 ID。邮件失败会重试，持续失败的条目可在提醒记录中查看。上线前由公司确认邮件渠道、授权角色和部署标识。

### 内网部署

License 文件与数据库一同保留和备份。`LICENSE_FILES_DIR` 可指向公司管理的私有目录，默认使用 `data/company-license-files/`，演示版使用 `data/demo-license-files/`。

长期运行 `node server.mjs`，服务每分钟自动扫描，关闭网页也会继续运行。该进程只监听本机回环地址，公司用户通过 HTTPS 反向代理访问。管理员将 `LICENSE_ACCOUNTS_FILE` 指向公司管理的账号 JSON 文件。每个键为小写企业邮箱，值包含 `name`、`passwordHash` 和 `admin`。至少需有一个管理员。密码哈希为十六进制随机盐（16 字节）与 `scryptSync(password, saltHex, 64)` 的十六进制结果，两段用冒号连接。`LICENSE_DB` 可指向有备份的 SQLite 文件，默认 `data/company.db`。`LICENSE_PORT` 默认 5086。
