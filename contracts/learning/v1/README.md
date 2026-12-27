# LearnPilot 本地接口 v1

仅用于 S01 的一次函数数表。请求体与回应均为 UTF-8 JSON。所有内部服务绑定 IPv4 回环，端口由操作系统分配。两段内部调用使用不同的临时 Bearer 凭据，启动器只将上游那一段交给 DeepTutor。浏览器经 DeepTutor 同源代理和已有的认证、阅读权限访问接口。模型、教材原文、文件名、题干、答案和成绩不会随计算请求下发。

## 请求顺序

| 调用者 | 方法与路径 | 输入和输出 |
| --- | --- | --- |
| 浏览器 | GET /api/learnpilot/v1/health/ready | 依次检查 Go 和 Rust。成功回传 version、request_id 和 capabilities 数组，必须支持 linear.sample。原核心的 /health/ready 单独反映 DeepTutor 就绪。 |
| 浏览器 | POST /api/learnpilot/v1/session | 空对象。由当前作用域的 DeepTutor 会话库创建会话，返回 version、session_id。首次计算才调用。 |
| 浏览器 | POST /api/learnpilot/v1/guide/next | 传 X-Learning-Version 为 1，体见 [example.json](example.json)。session_id 替换为上一步结果。适配器检查所属会话并生成 request_id。成功包包含 version、request_id、event，事件复用 StreamEvent.to_dict()，type 为 result，source 为 learnpilot，stage 为 linear.sample，metadata 包含 operation_id 和按输入次序排列的 points。 |
| DeepTutor → Go | POST /v1/guide/next | 相同的输入结构，session_id 换为临时密钥派生的 32 位十六进制代号。成功包含 version、request_id、points。只支持数表，不发题、不计分。 |
| Go → Rust | POST /v1/compute/sample | 只给 linear 对象中的 k、b、xs。返回 version、request_id、points。保持重复值和原顺序，逐点执行 y = k × x + b，f64 双精度。没有持久化和脚本入口。 |
| 启动器、适配器、Go | GET /health/ready | 各进程复核下游版本和能力，成功形如 {"version":"1","request_id":"…","capabilities":["linear.sample"]}。 |
| 浏览器本页 | learnpilot:viewport | 仅在 window 分发 CustomEvent。detail 含 material_id、revision、从 1 开始的 pdf_page、页顶相对位置 scroll_fraction、实际缩放倍数 zoom、selection_revision。后者暂为 0。样章版本 s01-1。本地文件每次打开分配独立临时标识，禁止按同名恢复。 |

## 约束与失败

- 详见 [schema.json](schema.json) 中的 operation、linear、result、failure 定义。k、b 和各 x 必须为有限数，绝对值不超过 10⁶，xs 长度 1–64。示例结果为 (0,4) 和 (2,0)。所有采样请求限制为 8192 字节。数值允许 0 系数作为常数情形。
- 内部 HTTP 头包括 Authorization、X-Learning-Version（字符串 1）、X-Request-ID（32 位小写十六进制）和计算必需的 X-Deadline-Ms（UTC 毫秒时间戳）。只重试同一操作号，每次尝试获得新请求号。前端总等待上限 6 秒，Python 转发预算 2.5 秒，Go 最多 2 秒且不超过剩余时限。取消通过 AbortController、断连监测和 Go 请求上下文传递。Rust 在计算前后检查时限，已开始的至多 64 点计算可以自然结束，返回值由取消方丢弃。
- 每个 Go 进程最多保留 256 个进行中或成功的会话与操作组合。同号同参复用结果，冲突拒绝，失败释放重试。重启或淘汰后可重新计算。此机制只覆盖无副作用的请求。没有正式作答事件接口或成绩写入。
- 失败体形如 {"version":"1","request_id":"…","error":{"code":"timeout","retryable":true}}。400/413 invalid_request，401 unauthorized，404 unknown_session 或 unknown_operation，409 incompatible_version 或 operation_conflict，499 cancelled，502 invalid_response，503 unavailable，504 timeout。无合法内部请求号时标识可为空。原认证或权限拒绝沿用 DeepTutor 的 401/403 格式。日志只采集服务名、请求号、HTTP 状态和耗时微秒。
- 服务启动时读取标准输出首行的端口并查健康。部分启动失败回收已启动的子进程并保留阅读。运行中掉线时，隔 2 秒尝试重新启动整对服务，保持 Go 对适配器的端口，每次运行最多自动恢复三次。重启未成功时，关闭本次应用再启动。退出后释放子进程和临时凭据。
