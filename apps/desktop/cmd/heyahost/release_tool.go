//go:build ignore

// Generate and verify release.json for Windows packaging on the build host.
// Run from apps/desktop with go run cmd/heyahost/{release_tool,update,release,layout}.go <dir> <version> <commit>.
// Requires the Go version in apps/desktop/go.mod.
package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) != 4 {
		fmt.Fprintln(os.Stderr, "用法 release-tool <目录> <版本> <提交>") // l10n:content 构建工具用法
		os.Exit(2)
	}
	if err := requireChannelEngine(os.Args[1]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	r, err := writeRelease(os.Args[1], os.Args[2], os.Args[3], localReleasePath)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(r.id())
}
