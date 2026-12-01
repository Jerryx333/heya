package main

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func tempFiles(t *testing.T, names ...string) []string {
	dir := t.TempDir()
	paths := make([]string, 0, len(names))
	for i, name := range names {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, make([]byte, 1024*(i+1)), 0o600); err != nil {
			t.Fatal(err)
		}
		paths = append(paths, path)
	}
	return paths
}

func dropOnBox(t *testing.T, tt *ui.Tester, paths ...string) {
	t.Helper()
	clip, ok := tt.Find("添加文件")
	if !ok {
		t.Fatal("no paperclip")
	}
	if !tt.DropFiles(clip.X+4, clip.Y+4, paths...) {
		t.Fatal("the box did not take the files")
	}
}

// removeAttachment points at an attachment, which shows its ×, and clicks it.
func removeAttachment(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	r, ok := tt.Find(name)
	if !ok {
		r, ok = tt.Find("查看 " + name)
	}
	if !ok {
		t.Fatalf("no attachment %q", name)
	}
	tt.Move(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	mustClick(t, tt, "移除 "+name)
}

// TestRemoveShowsOnHover: × shows only while the pointer is on the
// attachment.
func TestRemoveShowsOnHover(t *testing.T) {
	h, tt := openQueuedTask(t, queueTaskAPI(), false)
	d := h.a.attachFor(h.a.taskDrafts[7])
	dropOnBox(t, tt, tempFiles(t, "notes.txt")...)
	h.uploads(t, 1)
	tt.Move(1, 1)
	tt.Frame()
	if hasLabel(tt, "移除 notes.txt") {
		t.Fatal("× shows with the pointer away")
	}
	removeAttachment(t, tt, "notes.txt")
	if len(d.items) != 0 {
		t.Fatal("the attachment is still there")
	}
}

func (h *testApp) uploads(t *testing.T, n int) {
	t.Helper()
	h.waitUntil(t, strconv.Itoa(n)+" uploads", func(appstate.Snapshot) bool {
		h.api.mu.Lock()
		defer h.api.mu.Unlock()
		return len(h.api.uploads) == n
	})
}

// TestAttachmentsDropUploadAndSendWithoutWords: files dropped on a task's box
// upload at once, show their names, and go with Send even with no words.
func TestAttachmentsDropUploadAndSendWithoutWords(t *testing.T) {
	api := queueTaskAPI()
	h, tt := openQueuedTask(t, api, false)
	dropOnBox(t, tt, tempFiles(t, "report.pdf", "data.csv")...)
	h.uploads(t, 2)
	tt.Frame()
	for _, label := range []string{"report.pdf", "1 KB", "data.csv", "2 KB"} {
		mustLabel(t, tt, label)
	}
	mustClick(t, tt, "排队发送") // the task is running: what goes now queues
	h.waitUntil(t, "sent", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) == 1
	})
	api.mu.Lock()
	call := api.sendCalls[0]
	api.mu.Unlock()
	if call.Text != "" || !reflect.DeepEqual(call.Attachments, []string{"00000000000000000000000000000001", "00000000000000000000000000000002"}) {
		t.Fatalf("%+v", call)
	}
	h.waitUntil(t, "box cleared", func(appstate.Snapshot) bool { return len(h.a.attachFor(h.a.taskDrafts[7]).items) == 0 })
}

// TestAttachmentsLimitAndFailureSayWhy: a fifth is refused on the spot; a
// failed upload says why and keeps Send off.
func TestAttachmentsLimitAndFailureSayWhy(t *testing.T) {
	api := queueTaskAPI()
	h, tt := openQueuedTask(t, api, false)
	names := make([]string, maxAttachments+1)
	for i := range names {
		names[i] = fmt.Sprintf("f%02d", i)
	}
	dropOnBox(t, tt, tempFiles(t, names...)...)
	h.uploads(t, maxAttachments)
	tt.Frame()
	full := fmt.Sprintf("最多 %d 个附件", maxAttachments)
	mustLabel(t, tt, full)
	removeAttachment(t, tt, "f00")
	tt.Frame()
	if hasLabel(tt, full) {
		t.Fatal("note outlived the removal")
	}
	api.mu.Lock()
	api.uploadErr = heyaapi.ErrBadRequest
	api.mu.Unlock()
	dropOnBox(t, tt, tempFiles(t, "broken.bin")...)
	h.waitUntil(t, "failure shown", func(appstate.Snapshot) bool {
		for _, item := range h.a.attachFor(h.a.taskDrafts[7]).items {
			if item.err != "" {
				return true
			}
		}
		return false
	})
	tt.Frame()
	mustLabel(t, tt, "broken.bin: 读不出这个文件")
	if _, ids := h.a.attachFor(h.a.taskDrafts[7]).ready(); ids {
		t.Fatal("a failed upload counts as ready")
	}
}

// TestEmptyFileIsNotAttached: a 0-byte file (a remote desktop's clipboard
// placeholder) is refused on the spot instead of failing its upload and
// holding Send off.
func TestEmptyFileIsNotAttached(t *testing.T) {
	api := queueTaskAPI()
	h, tt := openQueuedTask(t, api, false)
	dir := t.TempDir()
	empty, placeholder := filepath.Join(dir, "notes.txt"), filepath.Join(dir, ".uuremote_aeawv893171979102789")
	for _, path := range []string{empty, placeholder} {
		if err := os.WriteFile(path, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	dropOnBox(t, tt, empty)
	tt.Frame()
	mustLabel(t, tt, "notes.txt 是空文件（0 字节），未添加")
	dropOnBox(t, tt, placeholder)
	tt.Frame()
	mustLabel(t, tt, "UU远程占位文件，未添加：先粘贴到访达，再添加粘贴后的文件")
	if items := h.a.attachFor(h.a.taskDrafts[7]).items; len(items) != 0 {
		t.Fatalf("%+v", items)
	}
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.uploads) != 0 {
		t.Fatal("an empty file was uploaded")
	}
}

// TestQueueEditBringsAttachmentsBack: Edit puts a queued message's files back
// into the box, already uploaded, and Send reuses their IDs.
func TestQueueEditBringsAttachmentsBack(t *testing.T) {
	api := queueTaskAPI()
	id := "0123456789abcdef0123456789abcdef"
	api.withdrawn = heyaapi.Withdrawn{Text: "看这个日志", Files: []heyaapi.FileInfo{{ID: id, Name: "log.txt", Size: 2048}}}
	h, tt := openQueuedTask(t, api, false)
	mustClick(t, tt, "编辑")
	h.waitUntil(t, "back in the box", func(appstate.Snapshot) bool { return *h.a.taskDrafts[7] == "看这个日志" })
	tt.Frame()
	mustLabel(t, tt, "log.txt")
	mustClick(t, tt, "排队发送") // the task is running: what goes now queues
	h.waitUntil(t, "sent", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) == 1
	})
	if got := api.sendCalls[0].Attachments; !reflect.DeepEqual(got, []string{id}) {
		t.Fatal(got)
	}
}

func TestWithAttachmentsSummary(t *testing.T) {
	got := withAttachments("看看", 2, []heyaapi.FileInfo{{Name: "a.pdf", Size: 3 << 20}})
	if got != "看看\n📎 a.pdf · 3.0 MB\n🖼 2 张图片" {
		t.Fatal(got)
	}
	if withAttachments("", 0, nil, 1) != "📎 1 个附件" {
		t.Fatal("pending")
	}
}

// TestNewTaskWithOnlyAnAttachment: a task can start from a file alone.
func TestNewTaskWithOnlyAnAttachment(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	dropOnBox(t, tt, tempFiles(t, "spec.md")...)
	h.uploads(t, 1)
	tt.Frame()
	mustClick(t, tt, "发送")
	h.waitUntil(t, "created", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.creates) == 1
	})
	if got := api.creates[0]; got.Prompt != "" || !reflect.DeepEqual(got.Attachments, []string{"00000000000000000000000000000001"}) {
		t.Fatalf("%+v", got)
	}
}
