# OC Asset Studio

专为日系原创角色设定表、场景壁纸、V1→V5 演进树与 Prompt/参考图谱系打造的本地资产管理工作台（**Rust + SQLite FTS5 + React/Vite**）。

## 核心特性
- **零搬家原位扫描（Rust Rayon 多核并行）**：直接索引 `/Volumes/JD_SSD/00_Agents/Antigravity/输出/` 下各日期批次与归集目录，SHA-256 自动去重并保留所有路径别名。
- **角色图鉴**：自动同步 `x-wallpaper-studio/prompts/anime-protagonist-roster.md` 与 `final-protagonist-prompts.md`，展示 17+ 位主角定妆表、Hex 色卡、基线 Prompt 与关联场景壁纸。
- **演进树与同步对比工作台**：展示 `定妆参考图 → V1 → V5` 血缘图谱，支持并排同步缩放与卷帘滑块对比，一键复制带参考图路径的 Codex 续写指令。
- **安全清理与一键打包**：UI 内移出废稿强制调用 `safe-rm` 挪入 `99_待删除/`；支持在页面一键触发 `build_pack.py` 产出 4K 多端壁纸包。
- **Codex 记账 CLI（`studio-log`）**：每次出图后可写入 `.asset.json` 旁车并同步入库，彻底避免 Prompt 与参考图血缘散落。

## 盘规存储落位
- 源码：`/Volumes/JD_SSD/10_代码/oc-asset-studio/`
- SQLite 主库：`/Volumes/JD_SSD/00_Agents/Antigravity/工作区/x-wallpaper-studio/.studio-db/library.db`
- 编译产物与缓存：`/Volumes/LQ1000/oc-asset-studio-target.noindex/` 与 `/Volumes/LQ1000/build-cache.noindex/oc-asset-studio/`

## 启动方式

### Windows 桌面客户端（推荐）
直接运行绿色版目录中的 `OC Asset Studio.exe`（内置原生 WebView2 独立应用窗口，无需命令行与外部浏览器）。本地自行编译打包可执行：
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\windows\build_and_run.ps1 -BuildOnly
```

### macOS / 服务端模式
```bash
/Volumes/JD_SSD/10_代码/oc-asset-studio/scripts/start.sh
```
浏览器打开 `http://127.0.0.1:8788`。

## 代码签名政策（Code Signing Policy）
Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- 本项目的所有官方 Windows 发行版均通过公开的 GitHub Actions 工作流（`.github/workflows/release-windows.yml`）直接从本仓库源码构建并提交签名；
- 本项目不会收集或上传用户本地素材与隐私数据；提交、审核与发版权限仅限仓库维护者。
- 详细配置见 [docs/SIGNPATH_SETUP.md](docs/SIGNPATH_SETUP.md)。

## Codex / Agent 出图记账 CLI
```bash
/Volumes/LQ1000/oc-asset-studio-target.noindex/release/studio-log \
  --output "/path/to/new-wallpaper.png" \
  --ref "/path/to/01-nagi-moe.png" \
  --parent "/path/to/v4.png" \
  --prompt "..." \
  --note "V5 统一赛璐璐笔触"
```
