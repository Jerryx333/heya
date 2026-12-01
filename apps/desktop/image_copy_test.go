package main

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	imagepng "image/png"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
)

// TestCopyImageFromItsMenu: a report's picture and the same picture shown
// large both have Copy Image on their context menu, which puts the picture
// itself on the clipboard as PNG, a JPEG too.
func TestCopyImageFromItsMenu(t *testing.T) {
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 640, 360)), nil); err != nil {
		t.Fatal(err)
	}
	task := heyaapi.Task{ID: 4, Title: "缠论图", Status: "idle", DisplayState: "done", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, downloads: map[string][]byte{"a": photo.Bytes()},
		task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-1), Text: "图在下面。",
			Attachments: []heyaapi.Attachment{{ID: "a", Mime: "image/jpeg"}}}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	var mu sync.Mutex
	var copied [][]byte
	h.a.copyPNG = func(data []byte) error {
		mu.Lock()
		defer mu.Unlock()
		copied = append(copied, data)
		return nil
	}
	h.a.selectTask(4)
	h.a.state.OpenTask(context.Background(), 4)
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasLabel(tt, "查看图片 1") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	waitCopied := func(n int) []byte {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for {
			mu.Lock()
			got := len(copied)
			mu.Unlock()
			if got >= n || time.Now().After(deadline) {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		mu.Lock()
		defer mu.Unlock()
		if len(copied) < n {
			t.Fatalf("Copy Image 没写剪贴板（第 %d 次）", n)
		}
		return copied[n-1]
	}
	check := func(data []byte) {
		t.Helper()
		img, err := imagepng.Decode(bytes.NewReader(data))
		if err != nil {
			t.Fatalf("剪贴板上不是 PNG：%v", err)
		}
		if b := img.Bounds(); b.Dx() != 640 || b.Dy() != 360 {
			t.Errorf("复制的不是原图：%v", b)
		}
	}

	if err := tt.RightClick("查看图片 1"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	mustChoose(t, tt, "复制图片")
	check(waitCopied(1))
	if h.a.imageOpen {
		t.Error("右键复制把大图也打开了")
	}
	for tt.Frame(); h.a.copiedAt.IsZero() && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(10 * time.Millisecond)
	}
	if h.a.copiedAt.IsZero() {
		t.Error("复制后没提示 Copied")
	}

	// Shown large, the same.
	mustClick(t, tt, "查看图片 1")
	tt.Frame()
	if err := tt.RightClick("缩放图片"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	mustChoose(t, tt, "复制图片")
	check(waitCopied(2))
}

// TestPNGDataKeepsPNG: a PNG goes to the clipboard as it
// is, and what is no picture fails.
func TestPNGDataKeepsPNG(t *testing.T) {
	var p bytes.Buffer
	if err := imagepng.Encode(&p, image.NewRGBA(image.Rect(0, 0, 4, 2))); err != nil {
		t.Fatal(err)
	}
	if got, err := pngData(p.Bytes()); err != nil || !bytes.Equal(got, p.Bytes()) {
		t.Fatalf("PNG 被改了：%v", err)
	}
	if _, err := pngData([]byte("not a picture")); err == nil {
		t.Fatal("坏数据没报错")
	}
}
