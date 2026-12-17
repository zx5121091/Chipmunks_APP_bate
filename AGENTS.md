# 掌上仓库

修改前先读[项目开发手册](docs/development/project-handbook.md)第 1、5 节，按任务查阅相关约束、验收记录和暂缓事项。

## 代码位置

- 本仓库使用 pnpm workspace。Expo 客户端在 `client/`，Express 服务端入口是 `server/src/index.ts`，Windows 同步助手入口是 `scripts/label_sync_server.py`。不要修改 `.coze` 和 `.cozeproj/`。
- `client/app/` 只放 Expo Router 路由和导航配置。页面写在 `client/screens/`，用 `@/components/Screen` 作容器。共用组件放在 `client/components/`，用 `@/` 引用客户端模块。
- 改根布局前先读 `client/app/_layout.tsx`，保留 `global.css` 引入、`Provider`、数据库启动流程和热更新入口。独立页面按现有 `STACK_ROUTES` 注册。
- `client/app/(tabs)/_layout.tsx` 管理工作台、单据、标签打印和设置。首页是 `client/app/(tabs)/index.tsx`，不要另建 `client/app/index.tsx`。保留自定义底栏、`mainTabRouter` 的返回逻辑和 Web 的 `height: 'auto'`。

## 样式与主题

- 沿用现有主题和共用控件。Tailwind CSS 通过 [Uniwind](https://docs.uniwind.dev/llms.txt) 生效，样式入口是 `client/global.css`。
- 共用颜色以 `client/resources/colors.ts` 为准，改色时同步 `client/global.css` 的对应变量，用 `client/utils/__tests__/designTokens.test.ts` 核对。
- 默认跟随系统。用户明确要求固定亮色或暗色时，调整 `client/components/ColorSchemeUpdater.tsx` 的 `DEFAULT_THEME`。

## 常用命令

- 安装依赖不用 npm 或 yarn。在 `client/` 执行 `npx expo install <包名>`，遇到网络故障重试两次，仍失败再用 `pnpm add <包名>`。在 `server/` 直接用 `pnpm add <包名>`。
- 在根目录按改动范围运行 `pnpm -w lint:client`、`pnpm -w lint:server` 或 `pnpm -w lint:all`，均包含 ESLint 和 TypeScript 检查。
- Windows 本地网页预览用根目录的 `启动本地Web预览.bat`。需要启动或重启前后端时可用 `coze dev`，该命令可能结束占用端口的进程。
