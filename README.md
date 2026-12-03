# 网易云音乐标准红主题补丁 v0.1.4（云村律动多面板版）

本补丁专为 [船板 Antigravity 主题补丁 (Anarcadia/chuanban-antigravity-theme-patch)](https://github.com/Anarcadia/chuanban-antigravity-theme-patch) `v6.0 ~ v6.2.2+` 的 `user/` 无损改装层设计，不修改 `core/` 内核，全面融合 `dsh-theme-netease-red` 精选音乐视觉元素，并将 **云村红·浅色** 与 **云村红·暗色** 嵌进 **「系统设置 → 外观界面 → 主题模式」** 胶囊栏末尾（第 8、9 格）。

## 核心特性（v0.1.4）

1. **多面板流式音浪律动与播放器交互（全面覆盖主对话 + 子 Agent + 旁白追问）**：
   - **多面板按需 42 柱频谱条**：主对话、子 Agent 面板（含无输入框的只读运行态）、旁白追问、分屏多对话以及悬浮展开输入框在流式生成时均各自浮现 42 根云村红跳动频谱条，支持排队条/审批卡智能避让、矩形相交精准遮挡检测与分栏拖拽同步对齐；结束瞬间仅对对应面板触发落针脉冲。
   - **播放器 ▶ 播放 / ❚❚ 暂停键**：纯 CSS 覆盖发送键与停止键（含空输入禁用态淡化），零破坏 React 原生 SVG 节点。
   - **侧栏工作区「黑胶 / 牛皮纸唱片袋」图标**：直认 Antigravity `2.37.0` 真实属性 `[data-project-icon="folder"]`，展开显示完整黑胶唱片，折叠显示半露黑胶的牛皮纸唱片袋。
   - **侧栏运行中会话、子 Agent 节点 & 副栏 Tab「正在播放」**：同时覆盖 `.agy-sidebar-row`、`[data-testid="subagent-node"]` 与 `[data-side-panel-strip] [data-tab-id]`，加上呼吸红竖条与迷你三柱均衡器（悬停行时平滑隐藏，避免与原生菜单键重叠）。
   - **乐评风与细节精调**：Markdown 引用块带双音符水印、代码块顶栏带音轨红线与迷你黑胶灯、工具调用卡片带音轨红边、思考过程折叠标题（含子 Agent 与旁白面板）带编曲红线、新建对话按钮红晕、模型选择器红韵悬停、点赞红心弹跳；输入框采用 4px 柔和立体外框与聚焦云村红光晕。
   - **Swarm 协作侧栏插件帧支持**：识别 `plugin://swarm--*` 插件帧，同步应用云村红深浅色主题。
2. **完整兼容船板最新补丁 v6.1.7**：
   - **样式隔离与自愈**：独立 `<style id="ncm-theme-isolated-style">` 精准插在 `#ag-custom-fonts` 之前并在被挪动时自动回位，零触发船板重排循环，同时绕过「A 原版配色」冷启动禁用 `custom.css`。
   - **全量版本与跨极性加固**：清除草墨石砚残留纸纹与绿文件胶囊、内置 `2.36.0+` boxed 气泡 `@layer base` 覆盖、适配最大化副栏悬浮输入框与 Token 统计官方 API 估价胶囊、锁定跨极性正文/气泡/弹卡文字色、联动船板「跟随系统」开关，并支持 `html[data-ag-window-hidden="1"]` 后台窗口动画休眠。
3. **可选微调项（需手动写入 `user/config.json` 的 `themeVars` 对象，默认均为不开启/默认值）**：
   - `"--ncm-default-mode": "auto"`：首次启动默认跟随系统自动切换浅色/暗色云村红（也可设为 `"light"` / `"dark"`）。
   - `"--ncm-sound": "on"`：开启 Web Audio 柔和双音生成完成提示音（默认关闭）。
   - `"--ncm-eq-dock": "off"`：关闭输入框上方的 42 柱频谱律动条（默认开启）。

## 快速安装 / 升级覆盖

在补丁目录运行：

```bash
node install-ncm-theme.mjs install
```

约 2.5 秒热重载后，打开 **「系统设置 → 外观界面」**，即可在 **「主题模式」** 胶囊栏最右侧选择 **云村红·浅色** 或 **云村红·暗色**。

## 查看状态与卸载

```bash
node install-ncm-theme.mjs status
node install-ncm-theme.mjs uninstall
```
