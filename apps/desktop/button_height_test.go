package main

import (
	"testing"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// TestButtonsOneHeight: the primary, outline and red buttons side by side
// are one height ( 细节普查: 26 against 30).
func TestButtonsOneHeight(t *testing.T) {
	var heights []float32
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Row(c).Gap(8).Padding(20).Children(func() {
			heights = heights[:0]
			for _, e := range []ui.Element{kit.PrimaryButton(c, "发送"), kit.OutlineButton(c, "继续"), kit.DangerButton(c, "删除")} {
				heights = append(heights, e.LayoutBounds().H) // as laid out the frame before
			}
		})
	}, 400, 100)
	tt.Frame()
	tt.Frame()
	if heights[0] == 0 || heights[0] != heights[1] || heights[1] != heights[2] {
		t.Fatalf("heights %v", heights)
	}
}

func requireSameButtonHeight(t *testing.T, tt *ui.Tester, secondary, primary string) {
	t.Helper()
	left, leftOK := tt.AccessByRole(ui.RoleButton, secondary)
	right, rightOK := tt.AccessByRole(ui.RoleButton, primary)
	if !leftOK || !rightOK || left.Bounds.H <= 0 || right.Bounds.H <= 0 {
		t.Fatalf("找不到有可测高度的按钮 %q 或 %q", secondary, primary)
	}
	t.Logf("%q 高 %.1f，%q 高 %.1f", secondary, left.Bounds.H, primary, right.Bounds.H)
	if diff := left.Bounds.H - right.Bounds.H; diff < -1 || diff > 1 {
		t.Fatalf("%q 高 %.1f，%q 高 %.1f，允许相差 1", secondary, left.Bounds.H, primary, right.Bounds.H)
	}
}
