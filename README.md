# @luckylillia-dev/plugin-puppeteer

幸运莉莉娅（LuckyLillia）的共享无头浏览器（Puppeteer / Chromium）渲染与截图服务插件。

## 功能特性

- 提供 `ctx.puppeteer` 服务，供网页预览、HTML 卡片绘制等插件按需复用同一个浏览器实例。
- 自动探测本机已安装的 Chrome / Edge / Chromium，也支持手动指定浏览器可执行文件路径。
- 支持跟随宿主内置「代理」插件设置、直连或自定义代理地址。
- 内置页面并发上限队列与空闲自动回收浏览器进程机制。
- 当启用 AI 工具服务（`tools`）时，自动注册网页截图与渲染工具。

## 开发

```sh
npm install
npm run check
npm test
npm run build
```
