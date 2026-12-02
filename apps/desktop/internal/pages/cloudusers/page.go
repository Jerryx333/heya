package cloudusers

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// 所有用户 lists every Heya cloud account with its sign-in methods and devices.
// The owner's Mac reads both nodes (GET /api/cloud/users); a heya without it, or
// a Heya reaching heya through a tunnel, has no such tab.
type Page struct {
	host               Host
	shown              bool // heya has the page
	loading            bool
	data               *heyaapi.CloudUsers
	err                *string
	refreshAfterDelete bool
	deleting           bool
	deleteErr          DeleteOutcome
	deleteRefreshed    bool
	visit              uint64
	deleteOwner        string
	deleted            map[string]bool
}

// DeleteOutcome describes the result of a confirmed account deletion.
type DeleteOutcome uint8

const (
	DeleteSucceeded DeleteOutcome = iota
	DeleteUnknown
	DeleteForbidden
	DeleteNotFound
	DeleteInvalid
	DeleteFailed
)

// Host connects the user list to settings and the app's UI scheduler.
type Host interface {
	// Context is called on the UI thread before a read starts.
	Context() context.Context
	// Run is called on the UI thread and executes work off the UI thread.
	Run(work func())
	// Update is called by a worker and executes apply on the UI thread.
	Update(apply func())
	// Users is called off the UI thread.
	Users(ctx context.Context, fresh bool) (heyaapi.CloudUsers, error)
	// TrialStates captures the current cloud session before a background read.
	TrialStates() func(context.Context, *heyaapi.CloudUsers)
	// DeleteAccount captures the signing session on the UI thread.
	DeleteAccount() func(context.Context, string) ([]string, DeleteOutcome)
	// ConfirmDelete waits for the answer off the UI thread.
	ConfirmDelete(func() kit.Question) bool
	// LastUsers is called off the UI thread.
	LastUsers(ctx context.Context) (heyaapi.CloudUsers, error)
	// Now is called during UI rendering.
	Now() time.Time
	// SignedIn is called on the UI thread and returns the account and device IDs.
	SignedIn() (string, []string)
	// Spinner is called during UI rendering.
	Spinner(*ui.Context)
	// RefreshInvites is called on the UI thread.
	RefreshInvites()
	// ReadError is called during UI rendering in the current language.
	ReadError(string) string
}

func New(host Host) *Page { return &Page{host: host} }

func (u *Page) Shown() bool { return u.shown }

// Left keeps the cached list and any read in progress for the next visit.
func (u *Page) Left() {
	u.visit++
	u.deleteErr = DeleteSucceeded
	u.deleteRefreshed = false
}

func (u *Page) AccountName(account string) string {
	if u.data != nil {
		for _, acct := range u.data.Accounts {
			if acct.ID == account {
				return cloudUserRows([]heyaapi.CloudUser{acct}, "", nil)[0].title
			}
		}
	}
	return ""
}

// Refresh reads the page; fresh asks heya to read the nodes again.
func (u *Page) Refresh(fresh bool) {
	if u.loading {
		return
	}
	u.loading = true
	ctx := u.host.Context()
	self, _ := u.host.SignedIn()
	trialStates := u.host.TrialStates()
	u.host.Run(func() {
		// The read runs a script against both servers, 10–30 s: first heya's
		// last list, which is at once, so the tab and the last accounts show now.
		if !fresh && u.cloudUsersLast(ctx) {
			return
		}
		users, err := u.host.Users(ctx, fresh)
		if err == nil {
			users = withoutDeletePermissions(users)
			if trialStates != nil {
				trialStates(ctx, &users)
			}
		}
		u.host.Update(func() {
			u.loading = false
			switch {
			case errors.Is(err, heyaapi.ErrNoCloudUsers):
				u.shown, u.data, u.err = false, nil, nil
			case err != nil:
				// heya has the page but could not read it now: the tab stays, with 重试.
				if u.data != nil {
					data := withoutDeletePermissions(*u.data)
					u.data = &data
				}
				u.deleteOwner = ""
				detail := err.Error()
				u.shown, u.err = true, &detail
			default:
				u.shown, u.data, u.err = true, u.withoutDeleted(users), nil
				u.deleteOwner = self
				unknown := u.deleteErr == DeleteUnknown
				u.deleteRefreshed = unknown && !u.refreshAfterDelete
				if !unknown || u.deleteRefreshed {
					u.deleteErr = DeleteSucceeded
				}
			}
			u.refreshDeletedUsers()
		})
	})
}

// cloudUsersLast shows heya's last list; true when heya has no such page, so
// there is nothing more to read.
func (u *Page) cloudUsersLast(ctx context.Context) bool {
	last, err := u.host.LastUsers(ctx)
	none := errors.Is(err, heyaapi.ErrNoCloudUsers)
	if err != nil && !none {
		return false // an older heya, or not reached: the slow read says
	}
	u.host.Update(func() {
		switch {
		case none:
			u.loading, u.shown, u.data, u.err = false, false, nil, nil
			u.refreshDeletedUsers()
		case last.At > 0 && (u.data == nil || u.data.At < last.At):
			u.shown, u.data = true, u.withoutDeleted(withoutDeletePermissions(last))
		default:
			u.shown = true
		}
	})
	return none
}

func (u *Page) View(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	if u.data == nil && u.err != nil {
		kit.ErrorRowWith(c, u.host.ReadError(*u.err), "", func() {
			if kit.OutlineButton(c, locales.CommonRetry()).Disabled(u.loading).Clicked() {
				u.Refresh(true)
			}
		})
		return
	}
	if u.data == nil {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			u.host.Spinner(c)
			ui.Text(c, locales.CloudUsersLoading()).FontSize(kit.FontBody).TextColor(p.Ink2)
		})
		return
	}
	d := u.data
	now := u.host.Now()
	self, selfDevices := u.host.SignedIn()
	users := cloudUserRows(d.Accounts, self, selfDevices)
	ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
		ui.Text(c, cloudUsersSummary(users, d.At, now)).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty().Grow(1)
		if u.loading {
			u.host.Spinner(c)
		}
		if kit.OutlineButton(c, locales.CloudUsersRefresh()).Disabled(u.loading).Clicked() {
			u.Refresh(true)
			u.host.RefreshInvites()
		}
	})
	if u.err != nil {
		kit.ErrorRow(c, u.host.ReadError(*u.err))
	}
	if u.deleteRefreshed {
		kit.ErrorRow(c, locales.CloudUsersDeleteRefreshed())
	} else if u.deleteErr != DeleteSucceeded {
		kit.ErrorRow(c, deleteErrorText(u.deleteErr))
	}
	if note := cloudUsersSyncNote(d.Sync); note != "" {
		ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Amber).LineHeight(1.4).Pretty()
	}
	for _, row := range users {
		ui.Column(c).Gap(8).FillWidth().Children(func() {
			ui.Column(c).Gap(3).FillWidth().Children(func() {
				ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
					ui.Text(c, row.title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong).Selectable()
					if self != "" && self == u.deleteOwner && !row.self && row.trial.CanDelete {
						if kit.CompactOutlineButton(c, locales.CloudUsersDelete()).Disabled(u.deleting).Clicked() {
							u.deleteAccount(row)
						}
					}
					for _, how := range row.signIn {
						kit.Tag(c, how)
					}
					if row.self {
						kit.Tag(c, locales.CloudUsersYou()).TextColor(p.Accent).Background(p.AccentSoft)
					}
				})
				if status := cloudUserTrialStatus(row.trial, now); status != "" {
					ui.Text(c, status).FontSize(kit.FontCaption).TextColor(p.Ink2)
				}
				ui.Text(c, row.line(now)).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
			kit.NavGroup(c, func() {
				for i, dev := range row.devices {
					if i > 0 {
						kit.NavRule(c)
					}
					ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
						ui.Column(c).Gap(3).Grow(1).Children(func() {
							ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
								ui.Text(c, kit.Fallback(dev.name, locales.CloudUsersUnnamed())).FontSize(kit.FontBody).TextColor(p.InkStrong)
								if dev.kind != "" && dev.kind != dev.name {
									kit.Tag(c, dev.kind)
								}
								if dev.self {
									kit.Tag(c, locales.CloudUsersThisMac())
								}
							})
							ui.Text(c, dev.line()).FontSize(kit.FontCaption).TextColor(p.Ink3)
						})
						if dev.seen != nil && now.Sub(*dev.seen) < userOnlineWithin {
							kit.Dot(c, p.Online, 7)
							ui.Text(c, locales.CloudUsersOnline()).FontSize(kit.FontBody).TextColor(p.Ink)
						} else {
							ui.Text(c, seenText(dev.seen, now)).FontSize(kit.FontBody).TextColor(p.Ink2)
						}
					})
				}
				if len(row.devices) > 0 && len(row.removed) > 0 {
					kit.NavRule(c)
				}
				switch {
				case len(row.removed) > 0:
					ui.Text(c, locales.CloudUsersRemoved(strings.Join(row.removed, locales.CommonListSeparator()))).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty().Padding(9, 14)
				case len(row.devices) == 0:
					ui.Text(c, locales.CloudUsersNoDevices()).FontSize(kit.FontBody).TextColor(p.Ink3).Padding(10, 14)
				}
			})
		})
	}
}

// The daemon's list only supplies display data. Delete permissions come
// from a successful signed admin read.
func withoutDeletePermissions(users heyaapi.CloudUsers) heyaapi.CloudUsers {
	users.Accounts = slices.Clone(users.Accounts)
	for i := range users.Accounts {
		users.Accounts[i].CanDelete = false
	}
	return users
}

func (u *Page) withoutDeleted(users heyaapi.CloudUsers) *heyaapi.CloudUsers {
	if len(u.deleted) != 0 {
		users.Accounts = slices.DeleteFunc(slices.Clone(users.Accounts), func(account heyaapi.CloudUser) bool {
			return u.deleted[account.ID]
		})
	}
	return &users
}

func (u *Page) refreshDeletedUsers() {
	if u.refreshAfterDelete && !u.loading {
		u.refreshAfterDelete = false
		u.Refresh(true)
	}
}

func deleteErrorText(outcome DeleteOutcome) string {
	switch outcome {
	case DeleteUnknown:
		return locales.CloudUsersDeleteUnknown()
	case DeleteForbidden:
		return locales.CloudUsersDeleteForbidden()
	case DeleteInvalid:
		return locales.CloudUsersDeleteInvalid()
	default:
		return locales.CloudUsersDeleteFailed()
	}
}

func (u *Page) deleteAccount(row cloudUserRow) {
	if u.deleting || u.deleted[row.trial.ID] {
		return
	}
	remove := u.host.DeleteAccount()
	if remove == nil {
		return
	}
	u.deleting, u.deleteErr, u.deleteRefreshed = true, DeleteSucceeded, false
	visit := u.visit
	ctx := u.host.Context()
	u.host.Run(func() {
		var deleted []string
		var outcome DeleteOutcome
		confirmed := u.host.ConfirmDelete(func() kit.Question {
			return kit.Question{
				Title: locales.CloudUsersDeleteTitle(), Message: locales.CloudUsersDeleteMessage(row.title),
				Yes: locales.CloudUsersDeleteConfirm(), Danger: true,
			}
		})
		if confirmed {
			deleted, outcome = remove(ctx, row.trial.ID)
		}
		u.host.Update(func() {
			u.deleting = false
			if outcome == DeleteNotFound {
				outcome = DeleteSucceeded
			}
			if visit == u.visit {
				u.deleteErr = outcome
			}
			if outcome == DeleteUnknown {
				u.refreshAfterDelete = true
				u.refreshDeletedUsers()
			}
			if !confirmed || outcome != DeleteSucceeded {
				return
			}
			if u.deleted == nil {
				u.deleted = make(map[string]bool)
			}
			u.deleted[row.trial.ID] = true
			for _, id := range deleted {
				u.deleted[id] = true
			}
			if u.data != nil {
				u.data = u.withoutDeleted(*u.data)
			}
			u.refreshAfterDelete = true
			u.refreshDeletedUsers()
		})
	})
}

// userOnlineWithin: a device seen this recently reads 刚刚在线 (the nodes
// write last seen about once a minute).
const userOnlineWithin = 5 * time.Minute

// cloudUserRow is one account as the page shows it: who (and how they sign
// in), when they were last here, and their devices with each machine once.
type cloudUserRow struct {
	trial   heyaapi.CloudUser
	title   string
	signIn  []string // 邮箱登录 | Google 登录 | GitHub 登录
	self    bool     // the account this Mac is signed in to
	created time.Time
	seen    *time.Time // the newest of its devices
	devices []cloudUserDevice
	removed []string // names of machines with nothing left in the account
}

// cloudUserDevice is one machine. The nodes keep a record per sign-in: a Mac
// has one for Heya and one for its engine (what phones connect to), and a
// reinstall adds both again, so records are folded by name.
type cloudUserDevice struct {
	name  string
	kind  string // Mac | iPhone | Android | "" (older records did not say)
	host  bool   // its engine is in the account: phones can connect
	self  bool
	added time.Time // the first of its records still in the account
	seen  *time.Time
}

// cloudUserRows orders the accounts for reading: this Mac's own first, then
// by who was here last; accounts never seen go last, newest first.
func cloudUserRows(accounts []heyaapi.CloudUser, self string, selfDevices []string) []cloudUserRow {
	rows := make([]cloudUserRow, 0, len(accounts))
	for _, acct := range accounts {
		row := cloudUserRow{trial: acct, self: self != "" && acct.ID == self, created: acct.Created}
		var names []string
		for _, identity := range acct.Identities {
			how := locales.CloudUsersEmail()
			for prefix, label := range map[string]string{"google: ": locales.CloudUsersGoogle(), "github: ": locales.CloudUsersGitHub()} {
				if rest, ok := strings.CutPrefix(identity, prefix); ok {
					identity, how = rest, label
				}
			}
			// One address signed in to two ways (email code and Google) is named once.
			if !slices.ContainsFunc(names, func(n string) bool { return strings.EqualFold(n, identity) }) {
				names = append(names, identity)
			}
			if !slices.Contains(row.signIn, how) {
				row.signIn = append(row.signIn, how)
			}
		}
		row.title = kit.Fallback(strings.Join(names, locales.CommonListSeparator()), acct.ID)
		row.devices, row.removed = foldUserDevices(acct.Devices, selfDevices)
		for _, dev := range row.devices {
			if dev.seen != nil && (row.seen == nil || dev.seen.After(*row.seen)) {
				row.seen = dev.seen
			}
		}
		rows = append(rows, row)
	}
	slices.SortStableFunc(rows, func(x, y cloudUserRow) int {
		switch {
		case x.self != y.self:
			return map[bool]int{true: -1, false: 1}[x.self]
		case x.seen != nil && y.seen != nil:
			return y.seen.Compare(*x.seen)
		case x.seen != nil || y.seen != nil:
			return map[bool]int{true: -1, false: 1}[x.seen != nil]
		}
		return y.created.Compare(x.created)
	})
	return rows
}

// foldUserDevices folds an account's records into machines by name: those
// with a record still in the account (newest seen first), and the names of
// the rest.
func foldUserDevices(records []heyaapi.CloudUserDevice, selfDevices []string) (live []cloudUserDevice, removed []string) {
	var order []string
	byName := map[string]*cloudUserDevice{}
	alive := map[string]bool{}
	for _, r := range records {
		dev := byName[r.Name]
		if dev == nil {
			dev = &cloudUserDevice{name: r.Name}
			byName[r.Name] = dev
			order = append(order, r.Name)
		}
		switch {
		case r.Kind == "host" || r.Platform == "mac":
			dev.kind = "Mac"
		case r.Platform == "ios" && dev.kind == "":
			dev.kind = "iPhone"
		case r.Platform == "android" && dev.kind == "":
			dev.kind = locales.CloudAndroid()
		}
		if r.Revoked != nil {
			continue
		}
		if !alive[r.Name] || r.Added.Before(dev.added) {
			dev.added = r.Added
		}
		alive[r.Name] = true
		dev.host = dev.host || r.Kind == "host"
		dev.self = dev.self || r.ID != "" && slices.Contains(selfDevices, r.ID)
		if r.LastSeen != nil && (dev.seen == nil || r.LastSeen.After(*dev.seen)) {
			dev.seen = r.LastSeen
		}
	}
	for _, name := range order {
		if alive[name] {
			live = append(live, *byName[name])
		} else {
			removed = append(removed, kit.Fallback(name, locales.CloudUsersUnnamed()))
		}
	}
	slices.SortStableFunc(live, func(x, y cloudUserDevice) int {
		switch {
		case x.seen != nil && y.seen != nil:
			return y.seen.Compare(*x.seen)
		case x.seen != nil || y.seen != nil:
			return map[bool]int{true: -1, false: 1}[x.seen != nil]
		}
		return 0
	})
	return live, removed
}

// line: 「最近在线 今天 16:04 · 11-10 注册」.
func (r cloudUserRow) line(now time.Time) string {
	if r.created.IsZero() {
		return seenText(r.seen, now)
	}
	return locales.CloudUsersRegistered(seenText(r.seen, now), r.created.Local().Format("01-02"))
}

// line: 「11-10 加入 · 手机可以连它」.
func (d cloudUserDevice) line() string {
	out := locales.CloudUsersAdded(d.added.Local().Format("01-02"))
	if d.host {
		out = locales.CloudUsersHostAdded(d.added.Local().Format("01-02"))
	}
	return out
}

func seenText(seen *time.Time, now time.Time) string {
	if seen == nil {
		return locales.CloudUsersNever()
	}
	return locales.CloudUsersSeen(agoText(*seen, now))
}

// cloudUsersSummary: 「5 个账号，今天 3 个上过线，7 台设备在用。21:56 读的。」
func cloudUsersSummary(rows []cloudUserRow, at int64, now time.Time) string {
	today, devices := 0, 0
	for _, row := range rows {
		devices += len(row.devices)
		if row.seen != nil && kit.SameDay(row.seen.Local(), now.Local()) {
			today++
		}
	}
	return locales.CloudUsersSummary(len(rows), today, devices, fmt.Sprint(at > 0), kit.ClockOf(time.UnixMilli(at).Local()))

}

// cloudUsersSyncNote speaks only when the two nodes disagree (heya's sync
// line: 「注意：海外节点 64 条、国内节点 60 条，还没同步齐」).
func cloudUsersSyncNote(sync string) string {
	rest, ok := strings.CutPrefix(sync, "注意：") // l10n:content 匹配服务端发来的文字
	if !ok {
		return ""
	}
	return locales.CloudUsersSyncMismatch(strings.ReplaceAll(strings.TrimSuffix(rest, "，还没同步齐"), "节点", "")) // l10n:content 匹配服务端发来的文字
}

func agoText(t, now time.Time) string {
	switch gap := now.Sub(t); {
	case gap < 2*time.Minute:
		return locales.CloudUsersJustNow()
	case gap < time.Hour:
		return locales.CloudUsersMinutesAgo(int(gap.Minutes()))
	case kit.SameDay(t.Local(), now.Local()):
		return locales.CloudUsersTodayTime(kit.ClockOf(t.Local()))
	}
	return kit.StampOf(t.Local(), "01-02 15:04")
}

func cloudUserTrialStatus(account heyaapi.CloudUser, now time.Time) string {
	if account.Activated != nil && *account.Activated {
		return locales.CloudUsersActivated()
	}
	if account.Expired {
		return locales.CloudUsersExpired()
	}
	if account.TrialEndsAt == nil {
		return ""
	}
	left := time.Unix(*account.TrialEndsAt, 0).Sub(now)
	if left <= 0 {
		return locales.CloudUsersExpired()
	}
	return kit.TrialRemaining(left)
}
