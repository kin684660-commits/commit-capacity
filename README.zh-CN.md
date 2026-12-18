# Commit · 提前预约 Agent 服务

[English](README.md) · [实现与测试](docs/live/README.md) · [接口定义](apps/live/public/api/openapi.json) · [原比赛提交历史](https://github.com/kin684660-commits/commit-capacity/tree/093e87477c75a6103793cfc5b1363d53ad599e7a)

**在线体验**　[预约服务](https://commit.jibai.site/reserve) · [我的订单](https://commit.jibai.site/orders) · [八步履约实验室](https://commit.jibai.site/learn) · [Agent 接口](https://commit.jibai.site/docs) · [原比赛凭证](https://commit.jibai.site/evidence/run_510deba24b1d)

可直接在浏览器中签署测试订单。签约后可以关掉网页，返回同一浏览器验收并导出 JSON。先试一次 `RFC 9110`，再演练主方超时。每笔订单使用独立测试额度，请勿输入私人数据。网站通过 HTTPS 提供服务，合约运行在服务器内置的测试 EVM。

Commit 把未来可用的服务次数作为预约对象。买方先看价格和时段，再确认服务条款。到点后由服务端发起调用，主服务失约可触发一次备用接管。交付按规则验收，未使用的执行费退回，可归责的违约从保证金赔付。

**此分支为赛后升级版。** 原比赛记录来自 X Layer 测试网 1952。新订单运行在持久化的单机 EVM 31337，实际执行 Solidity，tCOM 没有兑换价值。禁止向本项目提供真实私钥、助记词或资金。所有网络请求均为公开数据读取或项目自己的服务，不连接交易账户。

![市场波动分析的任务参数、主备报价和预约明细](docs/live/reserve.png)

**六项验收**　[用一笔 OKX 公开行情订单演示报价、预约、执行、超时接管、验收和结算](docs/live/acceptance.zh-CN.md)。文档也提供两笔同窗口浏览器对照实验，以及正常模式下延迟 HTTP 回包的独立测试。

## 三分钟跑一笔

需要 Node.js 22.13 以上，推荐使用 Node 24。在 macOS 或 Linux 的仓库根目录执行以下命令。压缩包自带运行代码，首次使用无需安装 npm 包。

```sh
(cd deploy/tokyo/live && shasum -a 256 -c commit-runtime.sha256)
mkdir -p .local/runtime
tar -xzf deploy/tokyo/live/commit-runtime.tgz -C .local/runtime
(cd .local/runtime && shasum -a 256 -c SHA256SUMS)
node --experimental-sqlite .local/runtime/server.mjs
```

1. 打开[预约服务](http://127.0.0.1:4320/)，选择网络协议检索，输入 `RFC 9110`，单次限时选 2 秒，故障演练选主方超时。
2. 获取实时报价并检查合计 0.050 tCOM。主备预约费各 0.020，另托管 0.010 执行费。签名后才锁定名额。浏览器只为本单生成一次性测试地址。
3. 关闭网页并保持服务进程运行。到点后用同一浏览器回到[我的订单](http://127.0.0.1:4320/orders)。检查主方超时与备用成功。超时是主动注入的，备用实际查询目录。
4. 选择确认或复核。若这次备用交付通过，买方收到 0.020 罚金，余额从初始 1.000 变为 0.970。确认这笔执行费只记一次。无操作时 60 秒后系统复验结算。
5. 下载订单 JSON，导入[履约实验室](http://127.0.0.1:4320/learn)。按顺序复盘八个步骤。把某一行结果改掉后再次导入，检查能否通过核验。

可在第二个终端用独立 Agent 发起同类实验。

```sh
node .local/runtime/agent.mjs http://127.0.0.1:4320 rfc 'RFC 9110' timeout appeal .local/proof.json
node .local/runtime/verify.mjs .local/proof.json
```

## 服务范围

| 服务 | 正常执行 | 备用处理 |
| --- | --- | --- |
| 网络协议检索 | 在 9,884 条 RFC 目录记录和原项目协议资料中按关键词检索 | 同一份目录，换用另一种排序规则 |
| 学术文献检索 | 访问 Crossref，返回标题、年份与 DOI | 请求 OpenAlex，检查条数、关键词和 DOI 去重 |
| 市场波动分析 | 读取 OKX 公开小时线，复算 24 小时变化和 K-means 振幅分组 | 调用同源历史行情接口，有共同故障风险 |

`live` 执行实际任务。`timeout`、`invalid`、`unavailable` 是明确标识并写入签名条款的故障演练。当前实现没有调用收费大语言模型。论文检索会把关键词发给外部服务，请勿输入个人或敏感资料。

## 代码与边界

- [原比赛使用记录](evidence/t31-user-side.md)记载 2026 年 9 月 18 日曾经通过 OKX AI 的 #13781 获取免费报价并创建预约。今天要证明市场内可调用，需要重新从正式用户入口测试。HTTP 兼容测试和行情调用各自只能证明对应路径。
- [测试网历史凭证](apps/live/data/xlayer-1952.json)中，5 号订单包含转让与结算，6 号订单保存了交付示例。12 月 17 日快照为 `status = 1`，即已关闭、未结算，主备各有 0.100 保证金尚锁定。参见[状态常量](packages/contracts/contracts/CommitmentRegistry.sol#L26)。两笔分开呈现。现版不操作原钱包，不提供新订单的二级转让。
- 赛后新增了服务端定时派发、跨服务共享库存、真实数据适配器、显式验收与规则复核、断点恢复、离线验签和交互教学。主备执行器、时钟、验证者与节点都由项目运行。这个信任假设决定了能证明的范围。
- 运行源码见 [apps/live](apps/live)，原领域模型、历史 Next.js 前端和 API 继续保留在仓库。设计、操作命令、自动化验证和风险见[技术指南](docs/live/README.md)与[切换手册](deploy/tokyo/live/README.md)。

使用 `corepack pnpm install --frozen-lockfile --ignore-scripts` 按锁文件安装构建依赖。运行 `corepack pnpm test:all` 复测领域模型、原 API、主备 HTTP、合约、打包和新服务，再用 `corepack pnpm --filter @commit/web build` 验证历史前端。赛后升级包含 Codex 辅助开发。许可见 [MIT](LICENSE)。
