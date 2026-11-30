package main

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/png"
	"testing"

	"github.com/egoist/mygo/ui"
)

func pngOf(t *testing.T, w, h int) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := png.Encode(&out, image.NewRGBA(image.Rect(0, 0, w, h))); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// A message's picture keeps twice its tile's shorter side, so that a wide
// or tall one is not blurred on a Retina screen.
func TestMessageThumbKeepsTileRows(t *testing.T) {
	box := messageThumbBox(1)
	for _, c := range []struct{ w, h, minShort int }{
		{1600, 800, 480},  // wide: its tile is 240×120, cropped
		{1200, 1200, 480}, // square: 240×240
		{1280, 4000, 360}, // long screenshot: 180×320 at 9:16
		{300, 200, 200},   // small: never enlarged
	} {
		bitmap, err := thumbnailShort(pngOf(t, c.w, c.h), box.Y, messageThumbPixels)
		if err != nil {
			t.Fatal(err)
		}
		w, h := bitmap.Size()
		if min(w, h) < c.minShort || w > c.w || h > c.h {
			t.Errorf("%d×%d kept %d×%d, want the shorter side at least %d", c.w, c.h, w, h, c.minShort)
		}
		if w*h > messageThumbPixels {
			t.Errorf("%d×%d kept %d pixels, over %d", c.w, c.h, w*h, messageThumbPixels)
		}
	}
	if box := messageThumbBox(2); box.Y < int(thumbWidth-thumbGap) {
		t.Errorf("squares keep %d, under their %v DIPs", box.Y, thumbWidth-thumbGap)
	}
}

// The thumbnails are bounded by their bytes: those shown longest ago go,
// those this frame shows stay however many.
func TestThumbnailsTrimOldestPastBudget(t *testing.T) {
	big, err := thumbnailIn(pngOf(t, 2000, 2000), 2000, 2000) // 16 MB
	if err != nil {
		t.Fatal(err)
	}
	a := &App{attachmentThumbs: map[string]*sessionImage{}, sessionImages: map[string]*sessionImage{}, imageFrame: 10}
	for n, key := range []string{"a", "b", "c", "d"} {
		a.attachmentThumbs[key] = &sessionImage{bitmap: big, used: uint64(n + 1)}
	}
	a.sessionImages["e"] = &sessionImage{bitmap: big, used: 10}
	a.attachmentThumbs["loading"] = &sessionImage{used: 0}
	a.trimImages()
	for _, key := range []string{"a", "b"} {
		if a.attachmentThumbs[key] != nil {
			t.Errorf("%s, shown longest ago, stayed", key)
		}
	}
	if a.attachmentThumbs["c"] == nil || a.attachmentThumbs["d"] == nil || a.sessionImages["e"] == nil || a.attachmentThumbs["loading"] == nil {
		t.Error("trimmed more than the budget asks")
	}

	// All shown now: none go, though past the budget.
	for _, image := range a.attachmentThumbs {
		image.used = a.imageFrame
	}
	a.attachmentThumbs["f"] = &sessionImage{bitmap: big, used: a.imageFrame}
	a.trimImages()
	if len(a.attachmentThumbs) != 4 {
		t.Errorf("trimmed thumbnails shown in this frame: %d left", len(a.attachmentThumbs))
	}
}

// Shown large before the full picture comes, it says so; failed, it says
// the preview is what shows, with Retry.
func TestImagePreviewSaysFullSize(t *testing.T) {
	bitmap, err := ui.DecodeBitmap(pngOf(t, 80, 50))
	if err != nil {
		t.Fatal(err)
	}
	a := &App{imageShown: bitmap, imageOpen: true, imageFull: imageFullLoading}
	tt := ui.NewTester(a.previewModal, 1120, 740)
	tt.Frame()
	if _, ok := tt.Find("正在读取原图…"); !ok {
		t.Errorf("没说在加载原图：%q", tt.Texts())
	}
	a.imageFull = imageFullFailed
	tt.Frame()
	if _, ok := tt.Find("重试读取原图"); !ok {
		t.Errorf("原图失败没给重试：%q", tt.Texts())
	}
}

// Closed and opened again while the first reading is on its way, the
// first one failing late does not turn the second to Retry, and the
// picture shows what the second read.
func TestImagePreviewDropsEarlierReading(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	thumb, err := ui.DecodeBitmap(pngOf(t, 20, 20))
	if err != nil {
		t.Fatal(err)
	}
	// The readings wait here, to answer in the order the test says.
	var queued []func()
	h.a.dispatch = func(fn func()) { queued = append(queued, fn) }
	h.a.showImage(thumb, func(context.Context) ([]byte, error) { return nil, errors.New("gone") })
	h.a.imageOpen = false
	h.a.showImage(thumb, func(context.Context) ([]byte, error) { return pngOf(t, 300, 200), nil })
	if len(queued) != 2 {
		t.Fatalf("readings: %d", len(queued))
	}
	queued[0]()
	if h.a.imageFull != imageFullLoading {
		t.Fatalf("前一次的失败盖掉了后一次：%v", h.a.imageFull)
	}
	queued[1]()
	if h.a.imageFull != imageFullDone || h.a.imageShown == nil {
		t.Fatalf("后一次没换上原图：%v", h.a.imageFull)
	}
	if w, _ := h.a.imageShown.Size(); w != 300 {
		t.Fatalf("显示的不是后一次读到的原图：宽 %d", w)
	}
}
