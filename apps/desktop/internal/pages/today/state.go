package today

import (
	"context"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

const todayInterval = 60 * time.Second
const todayPendingDelay = 3500 * time.Millisecond
const todayPendingLimit = 3

// Owned by the UI thread. Cancellation plus a generation protects both leaving
// the page and a newer activation request from a late response.
type Page struct {
	host                   Host
	data                   heyaapi.TodayView
	ready, failed, visible bool
	pendingRetries         int
	pendingDue             time.Time
	seq                    uint64
	next                   time.Time
	cancel                 context.CancelFunc
}

func (a *Page) Left() {
	if a.cancel != nil {
		a.cancel()
		a.cancel = nil
	}
	if a.visible {
		a.seq++
	}
	a.visible = false
	a.pendingRetries = 0
	a.pendingDue = time.Time{}
	a.next = time.Time{}
}

func (a *Page) Refresh(now time.Time) {
	t := a
	if t.visible && now.Before(t.next) {
		return
	}
	if !t.pendingDue.IsZero() {
		if now.Before(t.pendingDue) {
			return
		}
		t.pendingRetries++
		t.pendingDue = time.Time{}
	}
	if t.cancel != nil {
		t.cancel()
	}
	t.visible, t.next = true, now.Add(todayInterval)
	t.seq++
	seq := t.seq
	ctx, cancel := context.WithCancel(a.host.Context())
	t.cancel = cancel
	a.host.Run(func() {
		data, err := a.host.ReadToday(ctx)
		a.host.Update(func() {
			if ctx.Err() != nil || seq != a.seq || !a.visible {
				return
			}
			a.failed = err != nil
			retry := err != nil
			if err == nil {
				a.data, a.ready = data, true
				pending := false
				for _, machine := range data.Machines {
					if machine.Why == "pending" {
						pending = true
						break
					}
				}
				// 都取到了就把补拉次数还回去：跨午夜等之后再出现的 pending 仍能补拉。
				if !pending {
					a.pendingRetries = 0
				}
				retry = pending
			}
			// 请求失败与 pending 共用有限补拉，连接恢复后不用等一分钟。
			if retry && a.pendingRetries < todayPendingLimit {
				a.pendingDue = a.host.Now().Add(todayPendingDelay)
				a.next = a.pendingDue
			}
		})
	})
}

type Host interface {
	Now() time.Time                                      // UI thread.
	Context() context.Context                            // UI thread.
	Run(work func())                                     // UI thread, runs work in the background.
	Update(apply func())                                 // Background thread, calls apply on UI.
	ReadToday(context.Context) (heyaapi.TodayView, error) // Background thread.
}

func New(host Host) *Page { return &Page{host: host} }
func (p *Page) Enter()    { p.next = time.Time{} }
func (p *Page) Activate() {
	if p.pendingDue.IsZero() {
		p.Enter()
	}
}
func (p *Page) Reading() bool { return p.visible || p.cancel != nil }
