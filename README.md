# 4.4 车机网易云

专为老款 **Android 4.4+（API 19）** 车机（如领克 CS11、1024×600 横屏、Chromium 30 内核 WebView）打造的轻量级 **单 APK 直连版** 网易云音乐客户端。

无需自建后端服务器、无需配置 Node/Docker，安装 APK 后打开即用，手机网易云 App 扫码登录即可畅听歌单、每日推荐、排行榜与私人 FM。

---

## 界面预览

| 我的歌单（四列自适应网格） | 当前播放（歌词同步 + 盲操/桌词入口） |
| :---: | :---: |
| ![我的歌单](screenshots/playlists.png) | ![当前播放](screenshots/nowplaying.png) |

| 驾驶盲操模式（44px 超大防眩光歌词） | 桌面悬浮歌词（切后台/导航仍实时同步） |
| :---: | :---: |
| ![驾驶盲操模式](screenshots/drivemode.png) | ![桌面悬浮歌词](screenshots/overlay.png) |

| 设置中心（音质 / 悬浮歌词锁定 / 离线缓存管理） |
| :---: |
| ![设置中心](screenshots/settings.png) |

---

## 核心特性

### 1. 车机专精播放与网络兼容（Android 4.4 深度适配）
- **本地音频流代理 (`AudioStreamProxy`)**：在 `127.0.0.1` 启动本地 HTTP 代理，解决 Android 4.4 Stagefright 不支持 TLS 1.2 + SNI、无法跟随 HTTP→HTTPS 302 跨协议重定向及缺少 `Referer` 导致的无限缓冲/无法播放问题。
- **边听边存离线缓存**：基于本地代理实现完整 MP3 流式缓存（按 `歌曲ID_码率` 去重，内置 **500 MB LRU 自动淘汰**，完整支持 `Range / 206` 进度拖拽），进地库、过隧道弱网秒开不断流。
- **ACC 断电登录态保护**：使用原生 `SharedPreferences` 双写备份账号 Cookie 与用户信息，防止老车机断电后 WebView `localStorage` 被清空导致频繁掉登录。
- **后台保活与音频焦点**：`AlwaysActiveWebView` 保持切后台/导航时歌词与连播不断；`MusicService` 完整处理 `AudioFocus`（导航语音播报时自动暂停并在结束后恢复）与车机方控按键（`RemoteControlClient` / `MediaSession`）。

### 2. 驾驶交互与视觉体验
- **驾驶盲操模式**：沉浸式全黑夜视防眩光界面 + **44px 超大居中歌词**；支持全屏**单击**播放/暂停、**左滑/右滑**切歌、**双击**红心收藏、**下滑**退出，并配有大字号 HUD 实时反馈。
- **桌面悬浮歌词**：系统级全局悬浮窗（兼容 Android 4.4 `TYPE_PHONE` 至 Android 8.0+ `TYPE_APPLICATION_OVERLAY`），支持拖动定位与坐标记忆、一键**锁定触摸穿透**（不影响底层导航地图触控）。
- **1024×600 横屏布局优化**：兼容 Chromium 30 Flexbox 排版、四列等高对齐歌单网格、无级界面缩放与底部安全留白调节，支持直觉触控大按钮。

### 3. 完整网易云功能
- 手机网易云「扫一扫」二维码登录
- 我的歌单、歌单详情分页加载（50 首/页）、红心收藏/取消收藏
- 发现页：每日推荐歌曲、每日推荐歌单、热歌榜 / 新歌榜 / 飙升榜 / 原创榜、私人 FM
- 全网歌曲/歌手搜索（`weapi`）、音质选择（标准 / 较高 / 极高）、播放模式切换（列表循环 / 单曲循环 / 随机播放）及断点续播

---

## 快速构建与安装

### 环境要求
- **JDK 17+**
- **Android SDK**（`compileSdk 34` / `minSdk 19` / `build-tools 33.0.1`）

### 构建 Debug APK
```bash
cd android
# 如未设置 ANDROID_HOME，请在 android/local.properties 中配置 sdk.dir=<你的Android SDK路径>
./gradlew :app:assembleDebug   # Windows 使用 gradlew.bat :app:assembleDebug
```
构建产物位于：`android/app/build/outputs/apk/debug/app-debug.apk`

### 安装到车机 / 模拟器
```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

---

## 目录结构

| 目录 | 说明 |
| :--- | :--- |
| `android/` | 纯 Android Framework 实现（零外部依赖，兼容 API 19–34），含本地代理、TLS 1.2 SNI、原生加密 API、悬浮歌词与媒体服务 |
| `web/` | 零框架原生 HTML/CSS/JS 车机播放器界面，兼容 Android 4.4 Chromium 30 WebView |
| `extras/` | 车机辅助工具 APK（如原生系统设置入口） |
| `STANDALONE.md` | 单 APK 直连版技术架构与验证说明 |

---

## 核心原生模块

- `MainActivity` / `LocalContentWebViewClient`：全屏 WebView 容器，拦截本地内置静态资源并放行现代 CDN TLS 证书。
- `NativeApi`：直连网易云 Web/API 接口（含 AES/RSA 加密与 Cookie 注入）。
- `AudioStreamProxy`：`127.0.0.1` 本地音频流代理 + 500 MB LRU 离线缓存。
- `FloatingLyricManager`：系统级桌面悬浮歌词窗口管理与防误触锁定。
- `MusicService`：前台服务、方控按键（`RemoteControlClient` / `MediaSession`）与 `AudioFocus` 管理。
- `Bridge`：Web 与 Native 双向通信桥接（播放状态、缓存管理、悬浮歌词、登录态备份）。

---

## 致谢与许可

- 本项目基于 [magalovania/ncm-cs11](https://github.com/magalovania/ncm-cs11) 进行单 APK 直连化改造、Android 4.4 播放兼容性修复与车机功能增强。
- 采用 [MIT License](LICENSE) 开源。仅供个人学习与车载体验交流使用，请尊重网易云音乐及相关版权方权益。
