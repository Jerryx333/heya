package appstate

import (
	"context"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// TestTaskTerminalReadsOnlyWhenAsked: the task's terminal is never read in
// the background, only one GET when the owner opens it.
func TestTaskTerminalReadsOnlyWhenAsked(t *testing.T) {
	api := &fakeAPI{taskTerminal: heyaapi.TaskTerminal{State: "live", Terminal: "heya-task-3-ab", Text: "画面"}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	store := heyaapi.NewMemoryStore()
	key, _ := heyaapi.GenerateKey()
	der, _ := heyaapi.MarshalPrivateKey(key)
	if err := store.Save(heyaapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "device", PrivateKey: der}); err != nil {
		t.Fatal(err)
	}
	s := New(Deps{Store: store, NewClient: func(string, *heyaapi.Signer) (API, error) { return api, nil }, PollInterval: time.Hour})
	s.Start(ctx)
	gets := func() []int64 {
		api.mu.Lock()
		defer api.mu.Unlock()
		return append([]int64(nil), api.taskTerminalGets...)
	}
	deadline := time.Now().Add(2 * time.Second)
	for s.currentAPI() == nil && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(40 * time.Millisecond)
	if n := len(gets()); n != 0 {
		t.Fatalf("read before asked: %d", n)
	}
	screen, err := s.ReadTaskTerminal(ctx, 3)
	if err != nil || screen.Terminal != "heya-task-3-ab" {
		t.Fatalf("read %+v %v", screen, err)
	}
	time.Sleep(40 * time.Millisecond)
	if got := gets(); len(got) != 1 || got[0] != 3 {
		t.Fatalf("reads %v", got)
	}
}
