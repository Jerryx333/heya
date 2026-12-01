package main

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"os"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"

	"github.com/egoist/mygo/ui"
)

// Several pictures shown together step through large with ← → and the
// bar's ‹ ›, stopping at the ends.
func TestImagePreviewSteps(t *testing.T) {
	set := make([]*sessionImage, 3)
	for n := range set {
		var data bytes.Buffer
		if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 100*(n+1), 80))); err != nil {
			t.Fatal(err)
		}
		bitmap, err := ui.DecodeBitmap(data.Bytes())
		if err != nil {
			t.Fatal(err)
		}
		set[n] = &sessionImage{bitmap: bitmap}
	}
	a := &App{}
	a.showImages(set, 1)
	tt := ui.NewTester(a.previewModal, 1120, 740)
	tt.Frame()
	if !hasText(tt, "2 / 3") || a.imageShown != set[1].bitmap {
		t.Fatalf("没打开点的那张：%q", tt.Texts())
	}
	tt.Key(0, ui.KeyRight)
	tt.Frame()
	if a.imageAt != 2 || a.imageShown != set[2].bitmap || !hasText(tt, "3 / 3") {
		t.Fatalf("→ 没到下一张：%d %q", a.imageAt, tt.Texts())
	}
	tt.Key(0, ui.KeyRight)
	tt.Frame()
	if a.imageAt != 2 {
		t.Fatal("最后一张还往后翻")
	}
	mustClick(t, tt, "上一张图片")
	tt.Frame()
	mustClick(t, tt, "上一张图片")
	tt.Frame()
	if a.imageAt != 0 || a.imageShown != set[0].bitmap {
		t.Fatalf("‹ 没到第一张：%d", a.imageAt)
	}
	// Zoomed, a step shows the next one fit to the window again.
	tt.Key(ui.Super, ui.KeyEqual)
	tt.Frame()
	if os.Getenv("HEYA_SHOT") != "" {
		cloudShot(t, tt, "image-preview")
		narrow := ui.NewTester(a.previewModal, 720, 540)
		cloudShot(t, narrow, "image-preview-narrow")
	}
	tt.Key(0, ui.KeyRight)
	tt.Frame()
	if a.imageAt != 1 || a.imageZoom.scale != 0 {
		t.Fatalf("放大后切换没回到适合窗口：%d %+v", a.imageAt, a.imageZoom)
	}
	mustClick(t, tt, "关闭图片")
	tt.Frame()
	if a.imageOpen || a.imageSet != nil {
		t.Fatal("关掉后图片组没清")
	}

	// One picture alone shows no stepping.
	a.showImages(set[:1], 0)
	tt.Frame()
	if _, ok := tt.Find("下一张图片"); ok {
		t.Fatal("单张图也有翻页")
	}
}

func hasText(tt *ui.Tester, want string) bool {
	for _, text := range tt.Texts() {
		if text == want {
			return true
		}
	}
	return false
}

// In a task, the owner's picture and the report's step into each other,
// one each in their messages.
func TestTaskImagesStepAcrossMessages(t *testing.T) {
	var one, two bytes.Buffer
	if err := png.Encode(&one, image.NewRGBA(image.Rect(0, 0, 300, 200))); err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(&two, image.NewRGBA(image.Rect(0, 0, 640, 400))); err != nil {
		t.Fatal(err)
	}
	task := heyaapi.Task{ID: 4, Title: "左右切换", Status: "idle", DisplayState: "done", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, downloads: map[string][]byte{"a": one.Bytes(), "b": two.Bytes()},
		task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
			{Kind: "owner", At: at(-3), Text: "多张图可以切换吗", Attachments: []heyaapi.Attachment{{ID: "a", Mime: "image/png"}}},
			{Kind: "report", At: at(-1), Text: "改好了。", Attachments: []heyaapi.Attachment{{ID: "b", Mime: "image/png"}}},
		}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(4)
	h.a.state.OpenTask(context.Background(), 4)
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); tt.Click("查看图片 1") != nil && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	for tt.Frame(); !hasText(tt, "1 / 2") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if !hasText(tt, "1 / 2") {
		t.Fatalf("点开你发的图，没有和回报的图连成一组：%q", tt.Texts())
	}
	tt.Key(0, ui.KeyRight)
	for tt.Frame(); (h.a.imageShown == nil || h.a.imageFull != imageFullDone) && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if h.a.imageAt != 1 || h.a.imageShown == nil {
		t.Fatalf("→ 没切到回报的图：%d %v", h.a.imageAt, h.a.imageShown)
	}
	if w, _ := h.a.imageShown.Size(); w != 640 {
		t.Fatalf("切过去显示的不是回报的图：宽 %d", w)
	}
	if !hasText(tt, "2 / 2") {
		t.Fatalf("没显示 2 / 2：%q", tt.Texts())
	}
}

// Esc closes the picture shown large and only it: the task stays open
// under it.
func TestImageEscapeKeepsTask(t *testing.T) {
	for _, typed := range []string{"", "还没发的话"} {
		t.Run(typed, func(t *testing.T) { imageEscapeKeepsTask(t, typed) })
	}
}

func imageEscapeKeepsTask(t *testing.T, typed string) {
	var one bytes.Buffer
	if err := png.Encode(&one, image.NewRGBA(image.Rect(0, 0, 300, 200))); err != nil {
		t.Fatal(err)
	}
	task := heyaapi.Task{ID: 4, Title: "Esc", Status: "idle", DisplayState: "done", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, downloads: map[string][]byte{"a": one.Bytes()},
		task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
			{Kind: "report", At: at(-1), Text: "改好了。", Attachments: []heyaapi.Attachment{{ID: "a", Mime: "image/png"}}},
		}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(4)
	h.a.state.OpenTask(context.Background(), 4)
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasLabel(tt, "查看图片 1") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	// The box has the focus as the task opens; words may wait in it.
	if typed != "" {
		tt.Type(typed)
		tt.Frame()
	}
	mustClick(t, tt, "查看图片 1")
	tt.Frame()
	if !h.a.imageOpen {
		t.Fatal("大图没打开")
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	tt.Frame()
	if h.a.imageOpen {
		t.Fatal("Esc 没关掉大图")
	}
	if h.a.selectedTask() != 4 {
		t.Fatal("Esc 关大图时把任务页也退掉了")
	}
	// Nor does it without a picture open.
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if h.a.selectedTask() != 4 {
		t.Fatal("没开大图时 Esc 把任务页退掉了")
	}
}
