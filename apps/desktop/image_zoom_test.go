package main

import (
	"bytes"
	"image"
	"image/png"
	"testing"

	"github.com/egoist/mygo/ui"
)

// A long screenshot opens fit to the window, too small to read; a click
// shows it at its size there, it scrolls and drags, and Fit, ⌘0 or a
// second click bring it back.
func TestImagePreviewZooms(t *testing.T) {
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 1100, 3300))); err != nil {
		t.Fatal(err)
	}
	bitmap, err := ui.DecodeBitmap(data.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	a := &App{imageShown: bitmap, imageOpen: true}
	tt := ui.NewTester(a.previewModal, 1120, 740)
	tt.Frame()
	img, ok := tt.Find("缩放图片")
	if !ok {
		t.Fatalf("没有大图：%q", tt.Texts())
	}
	if a.imageZoom.scale != 0 || img.H > 740 {
		t.Fatalf("打开时没有适合窗口：%+v %v", a.imageZoom, img)
	}
	if _, ok := tt.Find("Zoom in"); ok {
		t.Fatal("放大按钮该去掉了")
	}
	if cl, ok := tt.Find("关闭图片"); !ok || cl.X > 200 {
		t.Fatalf("关闭不在左边：%v", cl)
	}

	mustClick(t, tt, "缩放图片")
	tt.Frame()
	if a.imageZoom.scale != 1 {
		t.Fatalf("点一下没放到原大：%v", a.imageZoom.scale)
	}
	if a.imageZoom.scroll.MaxY <= 0 {
		t.Fatal("放大后不能上下滚动")
	}
	tt.Scroll(560, 400, 0, 300)
	tt.Frame()
	if a.imageZoom.scroll.Y <= 0 {
		t.Fatal("放大后滚不动")
	}
	y := a.imageZoom.scroll.Y
	tt.Press(560, 400)
	tt.Move(560, 380)
	tt.Move(560, 300)
	tt.Release(560, 300)
	tt.Frame()
	if a.imageZoom.scale != 1 {
		t.Fatal("拖动被当成了点击")
	}
	if a.imageZoom.scroll.Y <= y {
		t.Fatalf("往上拖没有往下看：%v → %v", y, a.imageZoom.scroll.Y)
	}

	tt.Key(ui.Super, ui.KeyEqual)
	tt.Frame()
	if a.imageZoom.scale != 1.5 {
		t.Fatalf("+ 没放大：%v", a.imageZoom.scale)
	}
	tt.Key(ui.Super, ui.Key0)
	tt.Frame()
	if a.imageZoom.scale != 0 || a.imageZoom.scroll.Y != 0 {
		t.Fatalf("⌘0 没回到适合窗口：%+v", a.imageZoom)
	}

	tt.Pinch(560, 400, 3)
	tt.Frame()
	if a.imageZoom.scale == 0 {
		t.Fatal("双指捏合没放大")
	}
	tt.Key(ui.Super, ui.Key0)
	tt.Frame()
	fit := float32(img.H) / 3300
	tt.Pinch(560, 400, 0.5)
	tt.Frame()
	if a.imageZoom.scale == 0 || a.imageZoom.scale >= fit {
		t.Fatalf("捏小没能比适合窗口更小：%v（适合 %v）", a.imageZoom.scale, fit)
	}
	tt.Pinch(560, 400, 0.001)
	tt.Frame()
	if a.imageZoom.scale != imageZoomMin {
		t.Fatalf("捏小到底不是 %v：%v", imageZoomMin, a.imageZoom.scale)
	}
	mustClick(t, tt, "适合窗口")
	tt.Frame()
	if a.imageZoom.scale != 0 {
		t.Fatalf("Fit 没回到适合窗口：%v", a.imageZoom.scale)
	}

	mustClick(t, tt, "关闭图片")
	tt.Frame()
	if a.imageOpen || a.imageShown != nil || a.imageZoom.scale != 0 {
		t.Fatal("关掉后状态没清")
	}
}
