package usage

import (
	"fmt"
	"math"
	"time"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Settings → AI → 用量 ( 第⑤步, 需求屏 9,  稿第 9 屏): 额度, a card
// per subscription account with the windows heya read for it (none guessed
// from the plan), then 余额, a card per pay-as-you-go provider. Each card
// says when it was read. GET /app/usage is read when the segment opens; no
// polling, except while heya says it is still reading the balances (the first
// open): then again aiUsageRetryAfter later, at most aiUsageRetries times.

// Page is what the segment read: loaded once an answer came, failed
// when the last read did not; readAt when the last answer came, retries how
// often this opening asked again for the balances.
type Page struct {
	host                 Host
	value                heyaapi.AppUsage
	loaded, busy, failed bool
	readAt               time.Time
	retries              int
}

// While heya reads the balances the segment asks again this much later, at
// most this many times an opening.
const (
	aiUsageRetryAfter = 5 * time.Second
	aiUsageRetries    = 2
)

// aiUsageColumnsAt is the body width from which the cards go two to a row.
const aiUsageColumnsAt = 560

// loadUsage reads GET /app/usage, keeping what was shown until it answers.
func (a *Page) loadUsage() {
	f := a
	if f.busy || !a.host.Available() {
		return
	}
	f.busy = true
	a.host.Read(func(value heyaapi.AppUsage, err error) {
		f.busy, f.failed = false, err != nil
		if err == nil {
			f.value, f.loaded, f.readAt = value, true, a.host.Now()
		}
	})
}

// Wanted reads usage when the segment is just chosen, or shown (the
// segment remembered from before) with nothing read yet.
func (a *Page) Wanted(opened bool) {
	f := a
	if opened || (!f.loaded && !f.busy && !f.failed) {
		f.retries = 0
		a.loadUsage()
	}
}

// usageRetry asks again, a while after an answer that said the balances
// were still being read; c is told when to draw next until then.
func (a *Page) usageRetry(c *ui.Context) {
	f := a
	if !f.loaded || f.busy || f.failed || !f.value.BalancesReading || f.retries >= aiUsageRetries {
		return
	}
	if left := aiUsageRetryAfter - a.host.Now().Sub(f.readAt); left > 0 {
		c.After(left)
		return
	}
	f.retries++
	a.loadUsage()
}

// usageRetryButton reads usage again now, as a new opening (its retries start over); greyed while a read is under way.
func (a *Page) usageRetryButton(c *ui.Context) {
	f := a
	if kit.OutlineButton(c, locales.AiUsageRetry()).Disabled(f.busy).Clicked() && !f.busy {
		f.retries = 0
		a.loadUsage()
	}
}

// aiUsageBody is the segment's body in a content area width wide.
func (a *Page) View(c *ui.Context, width, bodyPadding float32) {
	f := a
	p := kit.Colors(c.Theme().Dark)
	columns := 1
	if width-2*bodyPadding >= aiUsageColumnsAt {
		columns = 2
	}
	a.host.Body(c, func() {
		a.host.Heading(c, locales.AiUsageTitle(), locales.AiUsageNote())
		switch {
		case f.failed:
			// 读不到 with 重试 (交接待办): asked again at once, a new opening's retries.
			kit.ErrorRowWith(c, locales.AiUsageFailed(), "", func() {
				a.usageRetryButton(c)
			})
		case !f.loaded:
			a.host.Spinner(c)
		}
		if !f.loaded {
			return
		}
		a.usageRetry(c)
		usage := f.value
		reading := usage.BalancesReading && len(usage.Balances) == 0
		if len(usage.Accounts) == 0 && len(usage.Balances) == 0 && !usage.BalancesReading {
			ui.Text(c, locales.AiUsageEmpty()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.5).Pretty()
			return
		}
		aiUsageGrid(c, columns, len(usage.Accounts), 12, func(i int) { a.aiUsageAccount(c, usage.Accounts[i]) })
		if len(usage.Balances) == 0 && !reading {
			return
		}
		ui.Column(c).FillWidth().Margin(8, 0, 0, 0).Children(func() {
			a.host.Heading(c, locales.AiUsageBalances(), "")
		})
		if reading {
			// Still reading after the retries an opening takes: said so, with 重试, not 正在读 for ever.
			if f.retries >= aiUsageRetries && !f.busy {
				ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
					ui.Text(c, locales.AiUsageBalancesSlow()).FontSize(kit.FontBody).TextColor(p.Ink2)
					a.usageRetryButton(c)
				})
				return
			}
			ui.Text(c, locales.AiUsageBalancesReading()).FontSize(kit.FontBody).TextColor(p.Ink2)
			return
		}
		aiUsageGrid(c, columns, len(usage.Balances), 12, func(i int) { a.aiUsageBalance(c, usage.Balances[i]) })
	})
}

// aiUsageGrid lays n cells out columns to a row, all the same width, gap
// apart.
func aiUsageGrid(c *ui.Context, columns, n int, gap float32, cell func(int)) {
	ui.Column(c).FillWidth().Gap(gap).Children(func() {
		for start := 0; start < n; start += columns {
			ui.Row(c).FillWidth().Gap(gap).AlignItems(ui.Stretch).Children(func() {
				for i := start; i < start+columns; i++ {
					ui.Column(c).Grow(1).Shrink(1).Basis(0).Children(func() {
						if i < n {
							cell(i)
						}
					})
				}
			})
		}
	})
}

// aiUsageCard is a card filling its cell.
func aiUsageCard(c *ui.Context, gap float32, body func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Grow(1).Gap(gap).Padding(16).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(body)
}

// aiUsageAccount is an account's card: tile, label, plan when heya knows it
// and when it was read; then its windows two to a row.
func (a *Page) aiUsageAccount(c *ui.Context, account heyaapi.UsageAccount) {
	p := kit.Colors(c.Theme().Dark)
	aiUsageCard(c, 12, func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			a.host.Mark(c, a.host.AccountName(account.Label))
			ui.Text(c, a.host.AccountName(account.Label)).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong).SingleLine().Shrink(1)
			if account.Plan != "" {
				kit.Tag(c, account.Plan)
			}
			ui.Box(c).Grow(1)
			if account.At > 0 {
				ui.Text(c, a.aiUsageReadAt(account.At)).FontSize(kit.FontCaption).TextColor(p.Ink3).Shrink(0)
			}
		})
		windows := Windows(account.Kind, account.Windows)
		aiUsageGrid(c, 2, len(windows), 16, func(i int) { a.aiUsageMeter(c, windows[i]) })
	})
}

// Windows are the account's windows: 5 hours, the week, then the
// week's per-model ones, as heya gave them. Claude's has no 5 hours: the
// owner's subscription has no such limit, so none is shown.
func Windows(kind string, windows []heyaapi.UsageWindow) []heyaapi.UsageWindow {
	var out []heyaapi.UsageWindow
	for _, all := range []bool{true, false} {
		for _, window := range []string{"5h", "week"} {
			if window == "5h" && kind == "claude" {
				continue
			}
			for _, each := range windows {
				if each.Window == window && (each.Model == "") == all {
					out = append(out, each)
				}
			}
		}
	}
	return out
}

// aiUsageWindowName is 5 小时, 每周, or 每周 · Opus for a model's own window.
func aiUsageWindowName(window heyaapi.UsageWindow) string {
	name := locales.AiUsageWeek()
	if window.Window == "5h" {
		name = locales.AiUsageFiveHours()
	}
	if window.Model != "" {
		return locales.AiUsageWindowModel(name, window.Model)
	}
	return name
}

// aiUsageMeter is one window: its name and percent, a thin bar, and when it
// resets (this Mac's time zone) while that is still ahead.
func (a *Page) aiUsageMeter(c *ui.Context, window heyaapi.UsageWindow) {
	p := kit.Colors(c.Theme().Dark)
	used := float32(math.Max(0, math.Min(100, window.Used)) / 100)
	ui.Column(c).FillWidth().Gap(4).Children(func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, aiUsageWindowName(window)).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine().Grow(1).Shrink(1)
			ui.Text(c, locales.AiUsagePercent(fmt.Sprintf("%.0f", window.Used))).FontSize(kit.FontBody).Bold().TextColor(p.Ink).Shrink(0)
		})
		ui.Row(c).FillWidth().Height(4).Radius(2).Background(p.Card2).Children(func() {
			if used > 0 {
				ui.Box(c).Grow(used).Basis(0).Height(4).Radius(2).Background(p.Accent)
			}
			if used < 1 {
				ui.Box(c).Grow(1 - used).Basis(0).Height(4)
			}
		})
		if window.ResetsAt != nil && time.UnixMilli(*window.ResetsAt).After(a.host.Now()) {
			ui.Text(c, locales.AiUsageResetAt(a.aiUsageWhen(*window.ResetsAt))).FontSize(kit.FontCaption).TextColor(p.Ink2)
		}
	})
}

// aiUsageBalance is a provider's card: its name, the balance (or that it
// could not be read) and when it was read.
func (a *Page) aiUsageBalance(c *ui.Context, balance heyaapi.UsageBalance) {
	p := kit.Colors(c.Theme().Dark)
	aiUsageCard(c, 4, func() {
		ui.Text(c, balance.Label).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
		if balance.Error == "unsupported" {
			ui.Text(c, locales.AiUsageBalanceUnsupported()).FontSize(kit.FontBody).TextColor(p.Ink2)
		} else if balance.Balance == nil || balance.Error != "" {
			ui.Text(c, locales.AiUsageBalanceUnreadable()).FontSize(kit.FontBody).TextColor(p.Ink2)
		} else {
			ui.Text(c, *balance.Balance).FontSize(kit.FontSection).Bold().TextColor(p.InkStrong)
		}
		if balance.At != nil && *balance.At > 0 {
			ui.Text(c, a.aiUsageReadAt(*balance.At)).FontSize(kit.FontCaption).TextColor(p.Ink3)
		}
	})
}

// aiUsageReadAt is 「14:20 读的」, with the date when it was not read today.
func (a *Page) aiUsageReadAt(ms int64) string { return locales.AiUsageReadAt(a.aiUsageWhen(ms)) }

// aiUsageWhen is 「14:20」 today, 「11-23 08:00」 another day (this Mac's time zone).
func (a *Page) aiUsageWhen(ms int64) string {
	at, now := time.UnixMilli(ms).In(time.Local), a.host.Now().In(time.Local)
	y, m, d := at.Date()
	ny, nm, nd := now.Date()
	if y == ny && m == nm && d == nd {
		return kit.ClockOf(at)
	}
	return kit.StampOf(at, locales.AiUsageDateFormat())
}

type Host interface {
	Available() bool                        // UI thread.
	Now() time.Time                         // UI thread.
	Read(done func(heyaapi.AppUsage, error)) // UI thread, reads in the background and calls done on UI.
	Body(*ui.Context, func())               // UI thread, draws the body callback on UI.
	Heading(*ui.Context, string, string)    // UI thread.
	Spinner(*ui.Context)                    // UI thread.
	Mark(*ui.Context, string)               // UI thread.
	AccountName(string) string              // UI thread.
}

func New(host Host) *Page { return &Page{host: host} }

// Left keeps the last response for the division's account labels.
func (p *Page) Left() {}

func (p *Page) Accounts() []heyaapi.UsageAccount {
	if !p.loaded || p.failed {
		return nil
	}
	return p.value.Accounts
}
