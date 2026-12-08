# Lumina Translate Chrome 扩展

极简苹果水晶风格划词翻译插件（Manifest V3），支持 **Gemini / DeepSeek / Qwen / 有道翻译**，以及 **Google Cloud Text-to-Speech** 原文与译文自然语音朗读。

## 安装步骤

1. 将 `Lumina-Translate-Extension.zip` 解压到一个独立的本地文件夹（解压后的文件夹内直接包含 `manifest.json`）。
2. 在 Chrome 地址栏打开 `chrome://extensions/`。
3. 打开右上角的「开发者模式」。
4. 点击左上角「加载已解压的扩展程序」，选中刚才解压出来的文件夹（即包含 `manifest.json` 的目录）。
5. 点击浏览器右上角 Lumina 图标 → 设置齿轮，配置你的大模型 API Key / 有道应用 ID 与应用密钥，以及 Google Cloud Text-to-Speech Service Account `.json` 密钥文件（或 API Key），并可一键测试连通与中英文朗读。

## 快捷键

- `Alt + T`：立即翻译当前选中的文本
- `Esc`：关闭悬浮翻译卡片
