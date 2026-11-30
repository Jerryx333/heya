//go:build darwin

package ui

import (
	"fmt"
	"testing"
)

// Reads the real CoreGraphics state on this Mac and prints it ( 验收:
// 空闲/锁屏读取函数在本机实际跑一次打印出秒数). The values depend on when the
// last keystroke was and whether the screen is locked, so no fixed assertion.
func TestSystemIdleReadout(t *testing.T) {
	idle, locked := InputIdle()
	fmt.Printf("InputIdle: idle=%.3f seconds locked=%v\n", idle, locked)
	if !locked && idle < 0 {
		t.Fatal("CoreGraphics input idle data unavailable")
	}
}
