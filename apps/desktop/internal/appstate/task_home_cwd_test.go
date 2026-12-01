package appstate

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

//: a folder picked under this Mac's home goes as ~/…, so heya on another
// Mac finds its own copy; when it has none, the error says so.
func TestCreateTaskSendsHomeFolderAsTilde(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil {
		t.Skip(err)
	}
	api := &fakeAPI{createResponse: heyaapi.CreateTaskResponse{ID: 7}}
	state := newTestState(t, api)
	picked := filepath.Join(home, "code", "ai", "kata")
	if _, err := state.CreateTask(context.Background(), heyaapi.CreateTaskRequest{Prompt: "x", Cwd: picked}); err != nil {
		t.Fatal(err)
	}
	if _, err := state.CreateTask(context.Background(), heyaapi.CreateTaskRequest{Prompt: "x", Cwd: "/opt/elsewhere"}); err != nil {
		t.Fatal(err)
	}
	if got := api.createCalls[0].Cwd; got != "~/code/ai/kata" {
		t.Fatalf("home folder sent as %q", got)
	}
	if got := api.createCalls[1].Cwd; got != "/opt/elsewhere" {
		t.Fatalf("other folder sent as %q", got)
	}
	api.createErr = &heyaapi.Error{Status: 400, Code: "cwd"}
	_, err = state.CreateTask(context.Background(), heyaapi.CreateTaskRequest{Prompt: "x", Cwd: picked})
	if err == nil || err.Error() != "另一台 Mac 上没有 ~/code/ai/kata，这个文件夹只在这台上有" {
		t.Fatalf("missing there: %v", err)
	}
	_, err = state.CreateTask(context.Background(), heyaapi.CreateTaskRequest{Prompt: "x", Cwd: "/opt/elsewhere"})
	if err == nil || err.Error() != "目录不存在，或者不是绝对路径" {
		t.Fatalf("other folder: %v", err)
	}
}
