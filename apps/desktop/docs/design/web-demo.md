# Heya 网页演示版

官网「在线体验」就是真实 Heya 编成的 js/wasm：同一套界面代码，后面接一个浏览器里的假 heya。访客打开就是主界面，不登录、不出协议和首次引导，不连任何服务器。

## 用法

```
cd apps/desktop
ENGLISH_LEARN_DIR=~/code/ai/sample-language-plugin scripts/build-web-demo.sh   # → build/web-demo/
```

产物整个目录放到官网 `dl/site/app/`（heya-relay 的 site/README.md 写了发布）。

加一条接口的演示答复：在 `internal/demo/routes.go` 的路由表登记一行，答复用 `heyaapi` 的类型。没登记的路由答 404，并记进 `demo.Missing()`；验收脚本走完各页后要求它是空的。

## 形状

```
main.go             共用：newAppWith、App
main_native.go      !js：今天的 main/newApp/ready（原样搬过来）
main_web.go         js：main → newWebApp → readyWeb（不往 ready 里加判断）
internal/demo       js&&wasm 才编：假 heya（http.Handler）、世界状态、剧本、英语桥
web-demo/           加载页 index.html、english 打包入口（esbuild）、预生成的朗读音频
```

- 假 heya 在 HTTP 层：`demo.Server` 是 `http.Handler`，`Server.NewClient` 返回真的 `*heyaapi.Client`，只把它四个 `http.Client` 的 Transport 换成进程内的 roundTripper（SSE 用 io.Pipe 流式）。这样真客户端的解析、错误码、重试、SSE 重连和全部可选接口都原样在跑，演示和真机只差服务器答什么；而且 heya 的请求不出进程，连不到外网（页面自己的静态文件和朗读音频是同源下载）。
- 任务状态的投影（`task.view`）只做了 running/idle/closed 和未读，没有照搬 heya `taskPresentation` 的 waiting/error：加带卡片或出错的剧情时要先补上。
- 世界状态只有一份 `World`，读接口全从它投影；改动一律在 `Server.mu` 里做，做完 `Version++` 再推 SSE。
- 剧本：每个任务一个 `Plan`，`Beat{After, Turn, Do}`。`Beat.Turn` 不等于任务当前轮次就作废，访客停止、追问、重开都会让轮次 +1，所以剧本和访客操作同一个任务不会打架。「要你定」「问你」等访客回答，不靠时间越过。页面切到后台时剧情暂停。
- English：插件的 TS（sample-language-plugin/node 的 packs/practice/today）由 esbuild 打成 `english-demo.js`，node:fs 换成内存加 localStorage（一个键），node:crypto 换成浏览器的实现。Go 侧经 syscall/js 调它。要 AI 建课、要 say 合成的路由不打包，建课答「演示里不能用」，`/api/audio` 读预先用真插件生成的 20 句音频（同源静态文件）。同伴（`/api/circle*`）在 heya 层，由假 heya 自己答，三个编的同伴。
- 本地文件（主题、语言、栏宽、草稿）：网页里 os 文件操作报错，load* 本来就回默认值；不另存。

## 存储

任务世界只在内存，刷新就从头再来。English 进度存 localStorage `heya-demo-english`，读坏了就清掉重种入门课。

## 不选的

- 实现 `appstate.API`（codex-sol 的方案）：类型上更硬，但 50 个方法加十几个可选接口都要手写，真客户端的重试、SSE、错误处理就不在演示里了；缺口靠另写检查器发现。HTTP 层用 `Missing()` 加验收覆盖它。
- Go 重写英语插件：两份逻辑会走样，要再写对照测试；打包 TS 就是同一份代码。
- 浏览器朗读（speechSynthesis）：声音和 Mac 上不一样，各浏览器也不一样。

## 隔离

`internal/demo` 只有 `js && wasm` 才编，Mac 构建里不可能引用到它；`TestNativeBuildHasNoDemo` 用 `go list -deps` 再确认一遍。几处系统调用（打开标志、进程组、websocket 拨号选项、信号）拆成 `_unix.go` / `_js.go` 小文件，Mac 那份是原来的代码。
