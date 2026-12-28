# MSIX 资源修改包实验

2026-10-18 测试了 MSIX 修改包能否在不改动原安装的情况下加载中文资源。探针安装成功，但未能覆盖目标资源，因此未接入插件。

## 实验结果及副作用

临时信任实验签名后，探针包成功登记。应用包上下文中的诊断进程仍读到原始 JS，资源覆盖未生效。

**移除可选包会影响主应用。** 实测 Windows 在移除时终止了 Claude，即使没有指定 ForceApplicationShutdown。不能确认应用正常退出。

探针和临时信任已移除。原应用仍登记，ASAR 和前端 JS 的哈希与基线一致。缺少完整的 profile 哈希基线，无法证明全部数据未变化。

## 本轮新增实现

- `scripts/msix-resource-probe.mjs` 构建独立、无执行权限的 MSIX 修改包，不安装。默认载荷只是给现有语言运行时追加无行为注释；指定语言时复用 `lib/install.mjs` 的 `plan` 生成真实中文补丁和官方简繁资源。没有另写补丁算法，没有打包 EXE/DLL 或 profile。
- 候选资源分别放在包内相对位置和对应真实安装位置的 ProgramFilesX64 VFS 映射下。本次探针未观察到主包资源被覆盖。
- `scripts/read-msix-resource-view.ps1` 使用微软 `Invoke-CommandInDesktopPackage` 启动隐藏、只读的独立诊断进程。通过 `GetCurrentPackageFullName` 核实真实包身份，比较该环境中资源的 SHA256，不启动 Claude 或读取会话。覆盖未通过时退出码为3。
- `scripts/manage-msix-resource-probe.ps1` 集中实验包安装/移除，两个操作均先检测原应用及包内辅助进程，运行中直接拒绝；安装还核对明确指定的包哈希和可信签名指纹。没有自动退出或终止应用的入口，不修改证书信任。可选包的查询与清理必须使用PackageTypeFilter Optional，默认Get-AppxPackage查询不能证明可选包已不存在。该脚本仅为后续明确授权的实验准备，未接入产品默认路径。

构建标记探针：

```powershell
node scripts/msix-resource-probe.mjs '<installed-package>\app' .handoff
```

构建真实中文载荷，证书主题须与之后签名匹配：

```powershell
node scripts/msix-resource-probe.mjs '<installed-package>\app' .handoff --publisher 'CN=ClaudeChineseResourceProbe' --locale zh-Hans --catalog-dir .catalogs
```

读取实际包视图：

```powershell
powershell.exe -NoProfile -NonInteractive -File scripts/read-msix-resource-view.ps1 -BuildReport '<generated-directory>\build.json'
```

## 本机真实结果

目标为 Claude 2.42304.0、Windows build 26300。下表是本轮真实执行，不是构造测试推断。

| 项目 | 结果 |
| --- | --- |
| 初次清单验证 | 失败。MainPackageDependency 不支持 MinVersion；修正后不再出现该错误 |
| 无签名资源修改包安装 | 失败，0x80073D2B。Windows 明确要求无签名包必须是主包，当前附加包不满足 |
| 微软 SDK 便携工具 | 官方 NuGet BuildTools 10.0.26100.7175，MakeAppx/SignTool 的微软签名有效；未安装系统 SDK |
| 标记包和官方中文载荷包 | 构建完成，MakeAppx 解包通过，两份包成功附加实验签名 |
| 实验签名包安装 | 未信任时返回 0x800B0109，临时信任后探针包出现在主包依赖中 |
| 主包上下文只读读取 | 通过。返回真实已注册 Claude 包身份，资源仍为原始哈希 |
| 有效资源覆盖 | 未通过；安装成功且确认依赖后，官方包上下文仍读到原资源哈希，验收脚本返回overlayVerified:false / 3 |
| 原入口中文、原 Cowork 中文、magpie 安装应用链路 | 未验证；不因已生成中文包而标为通过 |
| 移除探针 | Windows 终止了原应用进程。程序文件哈希未变，无法证明完整退出或全部应用数据未变 |
| 清理 | 已移除探针、依赖关系和临时证书信任 |

## 继续实验的边界

微软说明无签名内容包适用于测试；本机实测又进一步限定不能用于本次附加修改包。自签名修改包安装需要可信签名，微软包签名文档要求将实验公钥证书加入本机 TrustedPeople，这会改变整机证书信任。

该方案未通过资源覆盖验证。实验不应自动添加系统信任。安装和清理可选包前都必须正常退出 Claude，使用集中脚本检查进程，避免并发写入或恢复原任务。

最新回归为120项，119通过、0失败、1文件符号链接fixture跳过。新增测试通过Windows ZIP/XML读取器验证多块资源，覆盖可执行文件、路径逃逸和Windows路径别名拒绝，并实际运行PowerShell进程检查夹具，证明活动主程序、不可读Claude路径及包内helper均会阻止部署。`npm run check`、脚本语法检查和 `git diff --check` 通过。

来源：[微软修改包说明](https://learn.microsoft.com/en-us/windows/msix/modification-packages)、[无签名包限制](https://learn.microsoft.com/en-us/windows/msix/package/unsigned-package)、[包上下文诊断命令](https://learn.microsoft.com/en-us/powershell/module/appx/invoke-commandindesktoppackage)、[实验签名证书信任](https://learn.microsoft.com/en-us/windows/uwp/packaging/create-certificate-package-signing)。
