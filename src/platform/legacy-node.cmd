@rem 一次性改名过渡。启动 Node 前读取旧变量，提示由 TypeScript 入口统一输出。
@if not defined HEYA_NODE if defined PAL_NODE set "heya_boot_node=%PAL_NODE%"
