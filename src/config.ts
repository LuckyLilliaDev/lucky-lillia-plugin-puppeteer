import { Schema } from '@luckylillia-dev/plugin-sdk'

export type ProxyMode = 'auto' | 'direct' | 'custom'

export interface Config {
  executablePath: string
  headless: boolean
  proxyMode: ProxyMode
  proxyServer: string
  timeout: number
  idleTimeout: number
  maxConcurrency: number
  noSandbox: boolean
  args: string[]
}

export const Config: Schema<Config> = Schema.object({
  executablePath: Schema.string().default('').description(
    'Chrome / Edge / Chromium 可执行文件路径；留空时自动检测系统已安装的浏览器',
  ),
  headless: Schema.boolean().default(true).description('使用无头模式运行浏览器'),
  proxyMode: Schema.union([
    Schema.const('auto').description('跟随内置「代理」插件设置'),
    Schema.const('direct').description('直连（不使用代理）'),
    Schema.const('custom').description('使用下方自定义代理地址'),
  ]).default('auto').description('浏览器网络代理模式'),
  proxyServer: Schema.string().default('').description(
    '自定义代理地址（仅 proxyMode 为自定义时生效），例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080',
  ),
  timeout: Schema.natural().role('ms').min(3_000).max(120_000).default(30_000).description(
    '默认页面加载与渲染超时时间',
  ),
  idleTimeout: Schema.natural().role('ms').min(0).max(3_600_000).default(300_000).description(
    '无活动页面后自动关闭浏览器的空闲时间；设为 0 表示常驻不自动关闭',
  ),
  maxConcurrency: Schema.natural().min(1).max(16).default(3).description(
    '允许同时打开的最大页面数量，超出时自动排队等待',
  ),
  noSandbox: Schema.boolean().default(false).description(
    '强制禁用 Chromium 沙箱（Docker / Linux root 环境会自动启用，一般桌面环境保持关闭即可）',
  ),
  args: Schema.array(Schema.string()).default([]).description(
    '传递给 Chromium 的额外命令行参数，例如 --disable-gpu',
  ),
})
