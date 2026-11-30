# 一次性改名过渡。启动 Node 前读取旧变量，提示由 TypeScript 入口统一输出。
legacy_node=
[ "${HEYA_NODE+x}" ] || legacy_node=${PAL_NODE-}
