# LearnPilot S01 运行说明

本目录是 DeepTutor 1.7.7 参照提交 37d9d984683e014a17c01751baf391dbe2933eec 的独立开发副本。只交付两个学生入口、离线阅读和一次函数计算。原始 DeepTutor 模块仍在，未配置远程模型。

## 在这台 Windows 机器上使用

进入 PowerShell，执行以下命令。当前副本依赖和程序已安装构建。

```powershell
Set-Location -LiteralPath D:\LearnPilot
.\start-learnpilot.ps1
```

打开终端最后给出的回环地址，路径为 /learning。首次编译可能需要等待。退出时在原终端输入 q 并回车。改用桌面窗口时运行下面的命令，关闭窗口即停止所启动的进程。

```powershell
Set-Location -LiteralPath D:\LearnPilot
.\start-learnpilot.ps1 -Desktop
```

- 打开后直接显示[自编两页 PDF](web/public/learnpilot/linear.pdf)。可翻页、放大、缩小、拖动分栏、收起助手。窄屏点右上边栏图标。用“打开 PDF”在浏览器内切换本地文件，可回到样章。已打开文件保留在本页内存中，换文件或重开应用要重新选择。没有原文上传。
- 点击“生成数表”，核对 0 对应 4、2 对应 0。改填系数 0.5、常数 −2 和取值 −3, 0, 0.25，核对结果 −3.5、−2、−1.875。侧栏为离线建议和本机数值计算，打开其他文件后保留独立样例。点击“错题答疑”写下草稿，返回教材再打开答疑，草稿仍在。刷新页面会清除草稿。
- 运行脚本只在子进程启用 LEARNPILOT_ENABLED=1。Web 也可直接用 Node 启动 scripts/learnpilot.mjs。脚本优先读取 Windows 保存的 PATH，只改本进程。默认数据根目录为用户主目录下的 .learnpilot-s01，子目录 workspace 对应 DEEPTUTOR_HOME，desktop 为独立 Electron 配置。可用 LEARNPILOT_HOME 指向独立、空白的外置目录。不要指向已有 DeepTutor 数据、安装目录或源码树。
- Python、Next 优先尝试 127.0.0.1 的 18801、18802，已占用时另选空闲端口。内部服务在绑定端口 0 后报告分配结果。健康端点为打印地址同源的 /api/learnpilot/v1/health/ready，完整契约见 [v1](contracts/learning/v1/README.md)。计算失败后原页和输入可继续用。有重试按钮时先等数秒再重试。持续不兼容或启动失败时，退出本次应用并用 -Rebuild 重启。
- 回退时先退出本次启动，确认日志显示 stopped，再从未设 LEARNPILOT_ENABLED 的新终端按上游方式启动独立副本。保留外置的独立数据根目录。默认的模块装配不会注册新接口，原学习首页仍可用。上游安装无需回写或恢复。不要向本地 origin 推送。

## 重新准备依赖

以下命令用于新副本。Python 选实际可用的 3.13，Go、Rust GNU 稳定工具链和 Node 需在 PATH。首次安装依赖需要网络。npm ci 只在独立开发副本运行。当前程序的运行无需付费密钥。

```powershell
Set-Location -LiteralPath D:\LearnPilot
$env:Path = [Environment]::ExpandEnvironmentVariables(
    [Environment]::GetEnvironmentVariable('Path','Machine') + ';' +
    [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path
)
$base = Join-Path $HOME '.workbuddy-ai\binaries\python\versions\3.13.12\python.exe'
if (!(Test-Path -LiteralPath '.venv')) { & $base -m venv .venv }
$python = Join-Path $PWD '.venv\Scripts\python.exe'
& $python -m pip install -r requirements/dev.txt -r requirements/modules/reading.txt 'pytest==8.4.2' 'pytest-asyncio==1.2.0' 'reportlab>=4,<5'
& $python -m pip check
npm.cmd --prefix web ci
npm.cmd --prefix apps/desktop ci
node -p "require('./apps/desktop/node_modules/electron')"
.\start-learnpilot.ps1 -BuildOnly
```

启动器复用上游 SourceRuntime、ProcessGroup 和 PDF.js 资源脚本。每次启动在 .learnpilot-bin 下创建独立同盘 Web 缓存，缓存内使用系统字体的根布局。关闭时只清理本次缓存。桌面本地开发窗口使用单独入口，未打包为安装程序。替换 Go、Rust 源码后需重新构建。

## 离线复核

用新的外置测试目录。端到端脚本需要 Edge、锁定的 Electron 和已构建的服务，截图与记录仅含自编样本。下列 PowerShell 命令在同一会话继续执行。

```powershell
$env:PYTHONUTF8 = '1'
$env:DEEPTUTOR_HOME = Join-Path $env:TEMP ('learnpilot-test-' + [guid]::NewGuid())
$evidence = Join-Path $env:DEEPTUTOR_HOME 'evidence'
go -C services/learning-go test -count=1 ./...
go -C services/learning-go vet ./...
cargo test --manifest-path services/compute-rs/Cargo.toml --locked --offline
& $python -m pytest -q tests/thesis/test_service_bridge.py
& $python -m pytest -q deeptutor/learning/tests/test_policy.py deeptutor/learning/tests/test_scheduler.py tests/reading/test_reading_page_render.py tests/reading/test_reading_pdf_media.py
npm.cmd --prefix web run typecheck
npm.cmd --prefix web run test:unit -- --maxWorkers=3
npm.cmd --prefix apps/desktop run check
npm.cmd --prefix apps/desktop test
node scripts/check-learnpilot.mjs $evidence
node scripts/check-learnpilot.mjs $evidence --desktop
```

测试脚本对本次创建的计算进程注入退出，检查回退、重启和重试。慢响应、错误版本和错误请求号使用受控的本地替身。真实模型、教材选区映射、正式交卷及成绩同步未在 S01 开启。样章已随项目提供，重制脚本 scripts/learnpilot_pdf.py 需要 Windows 黑体和宋体。
