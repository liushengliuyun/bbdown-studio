# BBDown Studio

集成 [BBDown](https://github.com/nilaoda/BBDown) 的 Bilibili 视频下载桌面工具。

Rust（Tauri 2）后端 + React / TypeScript 前端，安装包内置 `BBDown.exe` 与 `ffmpeg.exe`，装完即可使用，无需另行配置命令行工具。

## 功能

- **链接解析**：支持 Bilibili 视频链接、BV 号、av 号、ep / ss 号（番剧、合集等）
- **分 P 选择**：解析后列出全部分 P（标题与时长），默认只勾选第 1 P，避免误下整个合集；支持全选 / 清空
- **画质与编码**：按解析结果选画质优先级（如 1080P 高码率 / 1080P 高清 / 720P 高清…）与编码优先级（AVC / HEVC / AV1），并展示可用画质与体积估算（单选显示该分 P；多选合并为一份对所有已选分 P 生效的画质列表，体积按分 P 显示区间；解析时强制 `-p ALL` 确保带 `?p=N` 的链接也会解析全部分 P 的画质）；同一画质的 AVC/HEVC/AV1 多种编码也合并为一个胶囊（显示当前编码优先级对应的编码与体积，悬停可看可用分 P 与全部编码）；胶囊可直接点击选择（再次点击恢复自动），部分分 P 不支持所选画质时会提示自动降级
- **下载选项**：仅下载音频、下载弹幕、跳过封面、跳过字幕
- **实时任务面板**：阶段与进度条、耗时、可展开的 BBDown 原始日志、取消任务、打开输出文件夹；有任务下载中时「开始下载」按钮会置灰并显示「下载中…」，避免重复提交产生重复任务/记录
- **下载历史**：自动记录完成的下载，可一键打开所在文件夹
- **扫码登录与登录状态**：在设置页点「扫码登录」弹出二维码，用手机 B 站 App 扫一扫即可自动保存 Cookie；侧边栏与设置页实时显示登录状态（头像、昵称、UID、大会员标识或游客提示）。也可直接粘贴 Cookie 或从本机 `BBDown.data` 导入
- **设置**：默认保存目录、默认画质 / 编码、深色 / 浅色主题、自定义 BBDown / FFmpeg 路径
- **系统要求**：Windows 10 / 11 x64（WebView2 运行时；Windows 11 已自带）

## 安装

前往 [Releases](../../releases) 下载最新的 `BBDown.Studio_<版本>_x64-setup.exe` 安装包，双击安装即可（当前用户安装，无需管理员权限）。

## 使用

1. 在「下载」页粘贴 Bilibili 视频链接，点击 **解析**（或直接回车）。
2. 在解析结果中勾选要下载的分 P，按需选择画质、编码与附加选项，确认保存目录。
3. 点击 **开始下载**，在下方任务面板查看进度、日志，完成后点击「文件夹」打开输出目录。

### 登录 Bilibili 账号

- 未登录（游客）时 BBDown 以游客身份请求，清晰度通常最高只有 480P。
- **推荐：扫码登录**。打开「设置 → 账号 Cookie」→ 点击「扫码登录」→ 用手机 B 站 App「扫一扫」扫描窗口中的二维码并在手机上确认，程序会自动保存 Cookie、刷新登录状态并显示账号昵称与头像。
- 也可以导入已有登录凭据：在本机 BBDown 目录运行 `BBDown login` 生成 `BBDown.data`，然后点击「从 BBDown.data 导入」；或直接粘贴 Cookie 字符串。
- 侧边栏底部会一直显示当前登录状态：已登录时显示头像、昵称与「大会员」标识，未登录时显示游客提示。
- Cookie 只保存在本机配置目录（`%APPDATA%\com.bbdownstudio.desktop\settings.json`），不会上传到任何服务器。

## 配置与数据位置

- 配置：`%APPDATA%\com.bbdownstudio.desktop\settings.json`
- 历史：`%APPDATA%\com.bbdownstudio.desktop\history.json`
- 默认下载目录：`%USERPROFILE%\Videos\BBDown`（可在设置或下载页修改）

## 从源码构建

环境：Node.js 20+、Rust stable（MSVC 工具链）、Windows。

```bash
npm install
npm run tauri dev      # 开发运行
npm run tauri build    # 构建 Release 与 NSIS 安装包
```

构建产物位于 `src-tauri/target/release/bundle/nsis/`。

仓库内已包含打包用的 `src-tauri/resources/bbdown/BBDown.exe` 与 `ffmpeg.exe`。如需替换版本，将同名文件放到该目录即可。

### 目录结构

```
src/                      React 前端（下载 / 历史 / 设置三个页面）
src-tauri/src/lib.rs      Rust 后端：调用 BBDown 解析与下载、解析输出、任务管理
src-tauri/resources/bbdown/  内置工具（BBDown.exe、ffmpeg.exe 及许可证）
src-tauri/tauri.conf.json Tauri 配置（窗口、资源打包、NSIS）
```

### 工作原理

- **解析**：调用 `BBDown <url> -info --show-all`，解析其文本输出得到标题、发布时间、UP 主页、分 P 列表及各分 P 的视频 / 音频流信息。
- **下载**：在后台线程中调用 `BBDown <url> -p <分P> [-q 画质] [-e 编码] [选项] --ffmpeg-path <内置 ffmpeg>`，逐行读取输出（自动识别 UTF-8 / GBK），转换为阶段进度与日志事件发给前端；取消任务时使用 `taskkill /T /F` 终止整个进程树。
- **Cookie**：若设置中有 Cookie，则以 `-c <cookie>` 传入。
- **登录**：Rust 后端直接调用 Bilibili 官方 passport 二维码登录接口（生成二维码 → 轮询扫码状态 → 从响应中提取 Cookie 并保存），二维码用 `qrcode` 在本地渲染为 SVG；登录状态通过 `x/web-interface/nav` 接口校验，返回昵称、UID、头像与大会员状态。

## 许可证与致谢

- 本软件源代码基于 **GPL-3.0** 许可证发布（见 [LICENSE](LICENSE)）。
- 内置 [BBDown](https://github.com/nilaoda/BBDown) v1.6.3（作者 nilaoda，GPL-3.0），许可证文本见 `src-tauri/resources/bbdown/BBDown-LICENSE.txt`。
- 内置 FFmpeg 8.0.1 essentials build（[gyan.dev](https://www.gyan.dev/ffmpeg/builds/)，GPL-3.0）。

本项目仅作为 BBDown 的图形界面前端，不包含任何破解或绕过付费内容的功能；请遵守 Bilibili 用户协议并尊重内容版权。
