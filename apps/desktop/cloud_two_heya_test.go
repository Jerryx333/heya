package main

import (
	"context"
	"slices"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// Two Heyas on one heya and one account (two Macs, or Heya 预览 beside Heya), 高风险评审  2026-11-22: both
// are told of a device that joined. One keeps it first; the other's 「不是我的，移除」 still removes it from the
// account (heya answers 404, the notice being answered), and says the notice was no longer valid (heya answers 404 for other reasons too, 复评).
func TestTwoHeyasOneKeepsOtherRemoves(t *testing.T) {
	api := &testAPI{}
	cn := newFakeNode(t, "cn", "email")
	h1, h2 := newTestApp(t, api, true), newTestApp(t, api, true)
	h1.waitReady(t)
	h2.waitReady(t)
	t1, t2 := signInByEmail(t, h1, cn), signInByEmail(t, h2, cn)
	api.cloudPending().list = []heyaapi.CloudPending{{Device: "P_local", Cloud: "d_9", Name: "陌生的 iPhone"}}
	h1.a.cloudTick(context.Background(), h1.a.state.Snapshot())
	h2.a.cloudTick(context.Background(), h2.a.state.Snapshot())
	t1.Frame()
	t2.Frame()
	if h1.a.cloud.allow == nil || h2.a.cloud.allow == nil {
		t.Fatal("两边都该弹新设备")
	}
	mustClick(t, t1, "知道了")
	h2.waitUntil(t, "第一个 Heya 答了", func(appstate.Snapshot) bool { return len(api.cloudPending().answers) == 1 })
	mustClick(t, t2, "不是我的，移除")
	h2.waitUntil(t, "移出账号", func(appstate.Snapshot) bool { return slices.Contains(cn.called(), "DELETE /v1/devices/d_9") })
	h2.waitUntil(t, "说通知已失效", func(appstate.Snapshot) bool {
		return sayM1Text(h2.a.cloud.note) == "这条通知已失效，已按你的选择移除「陌生的 iPhone」"
	})
	if got := api.cloudPending().answers; !slices.Equal(got, []string{"P_local=true", "P_local=false"}) {
		t.Fatalf("answers %v", got)
	}
}

// The other Heya, looking again, finds the device no longer pending: its notice closes unanswered.
func TestTwoHeyasAnsweredNoticeCloses(t *testing.T) {
	api := &testAPI{}
	cn := newFakeNode(t, "cn", "email")
	h1, h2 := newTestApp(t, api, true), newTestApp(t, api, true)
	h1.waitReady(t)
	h2.waitReady(t)
	t1, t2 := signInByEmail(t, h1, cn), signInByEmail(t, h2, cn)
	api.cloudPending().list = []heyaapi.CloudPending{{Device: "d_9", Name: "Ann 的 iPhone"}}
	h1.a.cloudTick(context.Background(), h1.a.state.Snapshot())
	h2.a.cloudTick(context.Background(), h2.a.state.Snapshot())
	t1.Frame()
	t2.Frame()
	mustClick(t, t1, "知道了")
	h2.waitUntil(t, "第一个 Heya 答了", func(appstate.Snapshot) bool { return len(api.cloudPending().answers) == 1 })
	h2.a.cloud.pendingNext = time.Time{}
	h2.a.cloudTick(context.Background(), h2.a.state.Snapshot())
	h2.waitUntil(t, "旧通知关掉", func(appstate.Snapshot) bool { return h2.a.cloud.allow == nil })
	t2.Frame()
	if t2.HasText("「Ann 的 iPhone」加入了你的 Heya 账号") {
		t.Fatal("答过的通知还在")
	}
	if got := api.cloudPending().answers; len(got) != 1 {
		t.Fatalf("关掉不该再答一次：%v", got)
	}
}

// Reads of heya's pending list come back in the order asked (复评): an older list, without a device
// that joined meanwhile, cannot land after a newer one and close the notice just shown for it, nor leave it
// marked seen. A read under way makes the next tick wait for it.
func TestCloudPendingOlderListCannotCloseNewerNotice(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	tt := signInByEmail(t, h, cn)
	pending := api.cloudPending()
	release, held, doneA := make(chan struct{}), make(chan struct{}), make(chan struct{})
	pending.mu.Lock()
	pending.list, pending.hold, pending.held = nil, release, held
	pending.mu.Unlock()
	h.a.cloud.pendingNext = time.Time{}
	snapshot := h.a.state.Snapshot()
	go func() { h.a.cloudTick(context.Background(), snapshot); close(doneA) }() // A: asked with nothing pending, held
	<-held
	pending.mu.Lock()
	pending.list = []heyaapi.CloudPending{{Device: "d_9", Name: "Ann 的 iPhone"}}
	pending.mu.Unlock()
	h.a.cloud.pendingNext = time.Time{}
	h.a.cloudTick(context.Background(), h.a.state.Snapshot()) // B: would see d_9; waits for A
	close(release)                                            // A lands, empty
	<-doneA
	tt.Frame()
	h.a.cloud.pendingNext = time.Time{}
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	h.waitUntil(t, "弹出 d_9", func(appstate.Snapshot) bool { tt.Frame(); return h.a.cloud.allow != nil })
	tt.Frame()
	if !tt.HasText("「Ann 的 iPhone」加入了你的 Heya 账号") {
		t.Fatalf("新设备的通知该在：%v", tt.Texts())
	}
	if got := pending.answers; len(got) != 0 {
		t.Fatalf("没人答却答了：%v", got)
	}
}
