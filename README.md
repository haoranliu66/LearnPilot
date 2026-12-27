# LearnPilot

LearnPilot 基于 [DeepTutor 1.7.7](https://github.com/HKUDS/DeepTutor/tree/37d9d984683e014a17c01751baf391dbe2933eec) 开发。Web 和桌面窗口默认使用 DeepTutor 原版工作区。打开 `/` 会进入 `/chat`，可以从左侧导航进入学习、资源和设置。`/learning` 保留原版学习首页。

## Windows 快速启动

新克隆的项目请先按[运行说明](LEARNPILOT.md#重新准备依赖)安装依赖和构建服务。准备好环境后，在项目根目录的 PowerShell 里运行。

```powershell
.\start-learnpilot.ps1
```

打开终端打印的本地地址。输入 `q` 并回车即可关闭服务。桌面版使用 `.\start-learnpilot.ps1 -Desktop`，关闭窗口即可退出。新工作区需要在设置中配置语言模型才能获得 AI 回复。

## S01 学生模式

使用 `.\start-learnpilot.ps1 -StudentLayout` 体验本地 PDF 阅读、错题答疑草稿和一次函数数表。可搭配 `-Desktop`。两种布局均启动本地 Python、Go 和 Rust 服务，学生模式的示例计算无需模型密钥。

- [运行、构建与测试](LEARNPILOT.md)
- [学习服务 v1 接口](contracts/learning/v1/README.md)
- [DeepTutor 原始说明](README.DeepTutor.md) · [Apache 2.0 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)

## 仓库说明

`main` 从上游源码快照独立初始化，保留原始许可和署名。本仓库停用了上游自动重置分支的 Pull 配置及定时检查。需要检查时可在 GitHub Actions 中手动触发。
