# 版本与验证范围

## 1.3.2

macOS 上多个 CLI 进程并发导出语言资源时，绑定同一路径的 socket 可能返回 `EEXIST`。该版本沿用 `EADDRINUSE` 的有限重试逻辑，不会删除其他进程的 socket，也不会忽略权限错误。回归测试覆盖错误注入和多进程共享词库缓存，逐个核对导出文件与哈希。

## 1.3.1

修复 Windows 非商店版 Squirrel 目录发现、ASAR 外置文件完整性检查和内嵌词条识别，更新繁体词库。Windows x64 MSIX 20.3155.1 的解包资源通过简繁体静态导出测试。Squirrel 目录使用真实资源模拟，未验证非商店版安装器或客户端冷启动。macOS 自动加载仍未实现。见 [1.3.1 发布说明](https://github.com/polang233/claude-desktop-zh/releases/tag/v1.3.1)。

## 1.3.0

2026-12-17 发布 `1.3.0`。Windows 实测 Claude Desktop 19.28495.1 主窗口和第三方推理设置窗口均加载简体中文。切换焦点曾中断一次文件选择，正常重开后通过。喜鹊 0.1.6157、0.1.6633 的插件宿主通过工具注册与侧栏接口测试。npm 和 GitHub Release 的下载包逐字节一致。 [更新说明](https://github.com/polang233/claude-desktop-zh/releases/tag/v1.3.0)

## 历史验证

2026-12-07 发布 `1.2.2`，修复 Claude 窗口消失后重扫和运行时监听器异常退出后恢复。标签通过 Windows、macOS、Ubuntu 检查，npm 与 GitHub Release 压缩包的 SHA-256 一致。 [更新说明](https://github.com/polang233/claude-desktop-zh/releases/tag/v1.2.2)

2026-11-28，版本 `1.2.1` 已发布。Windows 默认使用运行时方式加载中文；新增随包固定并校验的 javaht 内置补丁方式，包含独立恢复器，可从备份还原应用文件与 `cowork-svc.exe`。合并 PR #9 后，监听器以进程级 `-ExecutionPolicy Bypass` 启动，不再受用户 `Restricted` 执行策略影响。

| 项目 | 验证范围 |
| --- | --- |
| Claude 4.x 简体自动加载 | Magpie `1.0.0`，新进程返回 `Applied`，界面为简体 |
| Claude 4.x 繁体 | 新进程首次自动尝试返回 `FocusChanged`；取消文件框后 `ApplyOnce` 返回 `Applied`，界面为繁体 |
| 语言资源 | 官方简体/繁体基础各匹配 42,171/42,170 条（约 98.8%），动态 51/51 |
| 前端归档 | Windows 商店版 `ion-dist.asar` 文件表、运行时 JS、`en-US` 资源解析通过 |
| Magpie 本地安装 | 已用最终 `1.2.1` tarball 替换本地插件目录，68 个文件、内置补丁脚本与执行策略参数核对通过 |
| npm / GitHub 发布 | npm `latest=1.2.1`；GitHub Release 资产已上传；registry 与 GitHub 包 SHA-256 一致 |
| 旧版资源写入 | 仅适用于未打包旧目录；商店应用明确拒绝写入 |
| 运行时监听器 | PR #9 的 `-ExecutionPolicy Bypass` 参数回归通过；未在策略为 `Restricted` 的独立机器复现 |
| 内置补丁 | Windows 11 实机应用和恢复通过；四份文件哈希与原始备份一致，签名恢复有效，中文资源清除，Cowork 服务重启 |
| macOS | `.app` 发现、`ion-dist.asar` 检查、手动 `runtime-export` 夹具通过；未在 Mac 实机验证，自动注入未实现 |

1.2.1 回归共 208 项：207 通过、0 失败、1 项文件 symlink 环境跳过。Windows 4.x 自动加载已实测；繁体首次自动尝试仍有文件框焦点瞬态，手动重试成功。macOS 自动启动不在本版本范围内。

历史实机测试的范围见[验证记录](validation.md)。
