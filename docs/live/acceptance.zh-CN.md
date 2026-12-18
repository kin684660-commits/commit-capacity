# 从报价到结算，复测六项功能

这是赛后升级版的验收方法。比赛版本以 [093e874](https://github.com/kin684660-commits/commit-capacity/tree/093e87477c75a6103793cfc5b1363d53ad599e7a) 为准。新订单使用服务器持久化的单机 EVM 31337 和无价值测试额度 tCOM。每笔订单在浏览器里临时生成独立测试身份，初始余额 1.000 tCOM。无需连接个人钱包。

## 自己走一笔包含两项任务的订单

1. 打开[行情接管演练](https://commit.jibai.site/reserve?service=market&scenario=timeout)。选择 2 次调用，勾选「为每次调用分别设置查询」，第一行输入 `BTC-USDT`，第二行输入 `ETH-USDT`。保留 5 秒单次时限，选择 1 分钟交付窗口。故障演练只对这笔订单的第一次主请求注入延迟。
2. 获取报价。预期主备预约费各 0.020，每次执行 0.020，合计预付 0.080 tCOM。签约前核对价格和时间。报价过期可重新询价。报价不锁库存。
3. 确认签约。进入倒计时后关掉页面。到约定时间过约 10 秒，用**同一浏览器、同一浏览器配置**回到[我的订单](https://commit.jibai.site/orders)。若在本机运行，须保持服务进程运行。短时网络异常时先查既有订单，避免另行签约。
4. 展开调用记录。第一项预期主方超时，Nova 调用 OKX 历史行情。第二项重新优先使用 SearchNode 的近期行情接口。每项均需 60 根连续且新鲜的已收盘小时线，查看分组结果和各自的数据来源。两条路径都依赖 OKX，数据源故障可能同时影响两者。
5. 在交付后 60 秒内确认或发起复核。无人操作时，按已约定规则自动复验。若 BTC 和 ETH 均达标且仅首次出现可归责超时，三次尝试只计两次执行费。主方赔付 0.020，买方净支出 0.060，余额 0.940。外部接口失败时以回执为准，不能将失败改成成功。
6. 点击核验，导出 CSV 和 JSON。CSV 每个合格调用只在第一行列执行费，不能按行情记录行数收费。把 JSON 导入[履约实验室](https://commit.jibai.site/learn)，或使用[快速开始](../../README.zh-CN.md)解压出的 `node .local/runtime/verify.mjs 订单.json` 离线核对。请勿公开包含个人查询的回执。

服务读取 OKX 公开行情，执行可复算的 K-means 分组。该演练无需交易所账户，不买卖资产，也不能证明 OKX AI 市场当前上架情况。

## 可重复的浏览器对照实验

按[工程指南](README.md)安装锁定的工作区依赖、执行 `corepack pnpm build:live` 并启动本机服务。使用已有的 Playwright 和 Chromium，可通过 `COMMIT_PLAYWRIGHT` 与 `COMMIT_CHROME` 指向模块和浏览器路径。该套件会实际生成两笔测试订单，默认仅连接本机。

```sh
corepack pnpm test:acceptance http://127.0.0.1:4320 .local/acceptance
```

仅当有权在 Commit 演示站提交测试单时，才使用下面的显式参数。脚本仅支持原站和回环地址，不接收任意远程 URL。运行前检查测试标记、链 ID、资产、调度器和主备可用性。

```sh
corepack pnpm test:acceptance --public-test .local/acceptance
```

[浏览器脚本](../../apps/live/scripts/acceptance.mjs)用两个空白浏览器会话，在同一个 60 秒窗口查询同一份 RFC 9110，单次时限为 2 秒。一笔正常，一笔受控延迟。测试使用随程序发布的 RFC 目录，结果可以离线复现。报价从 HTTP 接口交给浏览器核对，在签约和确认按钮各点击一次。服务端先锁主备共享名额，再按时调度。

| 要验收什么 | 可观察的判据 | 代码入口 |
| --- | --- | --- |
| 服务报价 | 两份报价出现后，库存与并发余量均不变。每单预付 0.050 | [makeQuote、availability](../../apps/live/src/orders.mjs) |
| 产能预约 | 相同窗口的剩余次数和并发名额各减一，再各减一。两笔均有 `CapacityReserved` 事件和 4 份开单签名 | [book](../../apps/live/src/orders.mjs)、[reserveFor](../../packages/contracts/contracts/ScheduledRegistry.sol) |
| 任务执行 | 预约时没有执行记录。两页关闭后到点开始，两次交付都早于重新打开页面，标题为 HTTP Semantics | [tick、dispatch](../../apps/live/src/orders.mjs)、[provide](../../apps/live/src/services.mjs) |
| 超时接管 | 正常单仅一次成功。延迟单首尝试至少 2,000 毫秒，下一次尝试由备用完成，同一逻辑序号只有一份计费结果 | [attemptHTTP](../../apps/live/src/providers.mjs)、[auditUnits](../../apps/live/src/orders.mjs) |
| 交付验收 | 进入 `review` 时尚无结算交易，测试浏览器点击确认，规则复验后出现一次 `accept` | [decide、finish](../../apps/live/src/orders.mjs) |
| 合约结算 | 两单执行费各 0.010，延迟单从主方保证金赔付 0.020。净支出 0.050 与 0.030，执行托管和双方的本单冻结额归零 | [finish](../../packages/contracts/contracts/ScheduledRegistry.sol)、[verifyOrder](../../apps/live/src/verify.mjs) |

每轮独立生成 `report.json`、每个阶段的 JSON、浏览器截图及结算 CSV。只有结束时 `pass` 为 `true` 并且程序退出码为 0 才算通过。可用库存会随其他订单变化。脚本用固定时段的非约束性报价复查余量。其他人同时锁定相交窗口会让严格差值断言失败，应先查看记录，勿将并发流量直接认定为超售。

## 如何排除备用接管完全依赖演练开关

[独立测试](../../apps/live/tests/late.test.mjs)把签约模式设为 `live`，使用真实系统时间、独立内存数据库和回环 HTTP。主方正常算出正确文档。测试只延迟这条本机连接的响应，直到备用交付并完成结算。系统达到 1,500 毫秒上限后必须放弃等待、调度备用、接受正确结果。并发确认两次，晚到的主方响应不能改写回执或获得第二份执行费。此测试随 `corepack pnpm test:live` 一起运行，也可以单独执行。

```sh
node --experimental-sqlite --experimental-strip-types --import ./scripts/ts-esm.mjs \
  --test apps/live/tests/late.test.mjs
```

**可验证的边界**　超时表示请求方在时限内没有收到答复，主方可能已经完成计算。当前只接入只读任务，系统能保证单个逻辑调用最多计费一次。若接入下单、支付等有副作用的服务，目标服务也需要共享幂等键和结果查询机制。单机链回执能够复验签名、事件及分账，不能独立证明外部数据真实性、运营者诚实或多节点共识。主备角色和复核器均由同一运营方管理。
