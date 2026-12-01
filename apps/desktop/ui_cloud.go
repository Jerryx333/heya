package main

import (
	"fmt"
	"heya/apps/desktop/locales"
	"runtime"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/ui/kit"
)

// The Heya cloud account's pages: signing in (in the first-run guide
// and on the account tab), the account tab, and the question when a device
// of the account wants to use this Mac. Done after Bitwarden's login and
// device pages, Signal's linked devices and Syncthing's "wants to connect":
// the code mailed is one field that takes a paste; removing this Mac says
// it signs out; the six digits are big, in two groups of three.

func cloudMethodNames() map[string]string {
	return map[string]string{"github": locales.CloudGitHub(), "google": locales.CloudGoogle()}
}

// cloudSignIn is the sign-in form: Heya is used signed in (「有账号
// 才能使用 heya」), so there is no "later".
func (a *App) cloudSignIn(c *ui.Context) {
	cs := a.cloud
	ui.Column(c).Gap(14).FillWidth().Children(func() {
		firstNote(c, cloudIntro(runtime.GOOS))
		switch {
		case cs.dcode != nil || cs.dcodeCancel != nil:
			a.cloudCodeWait(c)
		case cs.flow != nil && cs.flow.Kind == "email":
			a.cloudCode(c)
		case cs.flow != nil:
			a.cloudBrowserWait(c)
		case cs.methodsErr != "":
			kit.ErrorRowWith(c, cs.methodsErr, "", func() {
				if kit.OutlineButton(c, locales.CommonRetry()).Clicked() {
					a.loadMethods()
				}
			})
		case cs.methods == nil:
			a.waitLine(c, locales.CloudConnecting())
		default:
			a.cloudMethods(c)
		}
		// The invite error goes once the code in the field changes.
		if cs.err != "" && !(cs.err == cs.inviteErr && strings.TrimSpace(cs.invite) != cs.inviteErrFor) {
			kit.ErrorRow(c, sayM1Text(cs.err))
		}
	})
}

// cloudCodeWait: this Mac shows a code for a signed-in Heya to approve, in a
// box of its own, the wait under it (统一规范版 第 4 屏).
func (a *App) cloudCodeWait(c *ui.Context) {
	cs := a.cloud
	p := kit.Colors(c.Theme().Dark)
	if cs.dcode == nil {
		a.waitLine(c, locales.CloudGettingCode())
	} else {
		ui.Text(c, locales.CloudCodeInstructions()).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty()
		ui.Box(c).FillWidth().Padding(14).Radius(kit.RadiusControl).Background(p.Card2).Children(func() {
			kit.MonoText(c, cs.dcode.UserCode, kit.FontDisplay).Bold().TextColor(p.InkStrong).Selectable().Margin(0, ui.Auto)
		})
		a.waitLine(c, locales.CloudWaitingApproval())
	}
	ui.Row(c).FillWidth().Children(func() {
		ui.Spacer(c)
		if kit.OutlineButton(c, locales.CommonCancel()).Clicked() {
			a.cancelSignIn()
		}
	})
}

// cloudMethods: the invite first, GitHub and Google where the node offers
// them, then the email field; adding a device to an account, small, on the
// last row with the email's button (统一规范版 第 2 屏).
func (a *App) cloudMethods(c *ui.Context) {
	cs := a.cloud
	p := kit.Colors(c.Theme().Dark)
	if len(cs.methods) == 0 {
		ui.Text(c, locales.CloudUnreachable()).FontSize(kit.FontBody).TextColor(p.Ink2)
		return
	}
	// New accounts need an invite, so it comes first with a title that
	// stays once the field is filled (: a friend could not tell what the
	// filled box was, nor that it goes with the sign-in below).
	ui.Column(c).Gap(6).FillWidth().Children(func() {
		ui.Text(c, locales.CloudInviteTitle()).FontSize(kit.FontBody).Bold().TextColor(p.Ink)
		kit.FieldInput(c, &cs.invite, locales.CloudInviteHint()).FillWidth().Label(locales.CloudInvite())
	})
	ui.Text(c, locales.CloudPickMethod()).FontSize(kit.FontBody).TextColor(p.Ink2)
	email, others := false, false
	for _, m := range cs.methods {
		if m == "email" {
			email = true
			continue
		}
		others = true
		label := cloudMethodNames()[m]
		b := kit.OutlineButton(c, label).Disabled(cs.busy).FillWidth()
		if b.Clicked() {
			a.startOAuth(m, c.Services().OpenURL) // the URL arrives after this frame: c.OpenURL would drop it
		}
	}
	if email {
		if others {
			ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
				ui.Box(c).Height(1).Grow(1).Background(p.Line)
				ui.Text(c, locales.CloudOrEmail()).FontSize(kit.FontCaption).TextColor(p.Ink3)
				ui.Box(c).Height(1).Grow(1).Background(p.Line)
			})
		}
		if kit.FieldInput(c, &cs.email, locales.CloudEmail()).FillWidth().Label(locales.CloudEmail()).Submitted() {
			a.sendCode()
		}
	}
	// Adding a device to an account, not signing up: last and small (	// a friend clicked it right after the invite field).
	// Too long for one line (English), the words before the link wrap; the
	// link and the button keep their width.
	ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Padding(4, 0, 0, 0).Children(func() {
		ui.Row(c).Gap(4).AlignItems(ui.Center).Grow(1).Shrink(1).Children(func() {
			ui.Text(c, locales.CloudAddDevice()).FontSize(kit.FontCaption).TextColor(p.Ink3)
			if kit.AccentTextButton(c, locales.CloudApproveSignedInMac()).Disabled(cs.busy).FontSize(kit.FontCaption).Shrink(0).Clicked() {
				a.startCodeSignIn()
			}
		})
		if email && kit.PrimaryButton(c, locales.CloudSendCode()).Disabled(cs.busy).Shrink(0).Clicked() {
			a.sendCode()
		}
	})
}

// cloudCode is the code mailed: one field that takes a paste, signing in
// once six digits are in; changing the email and asking again on the last
// row, 登录 at its end (统一规范版 第 3 屏).
func (a *App) cloudCode(c *ui.Context) {
	cs := a.cloud
	flow := *cs.flow // a click below may finish it
	p := kit.Colors(c.Theme().Dark)
	ui.Text(c, locales.CloudCodeSent(flow.To)).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty()
	if kit.FieldInput(c, &cs.code, locales.CloudCodeHint()).FillWidth().Label(locales.CloudCode()).FontSize(kit.FontEmphasis).Submitted() {
		a.finishCode()
	}
	ui.Row(c).Gap(14).AlignItems(ui.Center).FillWidth().Children(func() {
		if kit.AccentTextButton(c, locales.CloudChangeEmail()).Clicked() {
			a.cancelSignIn()
		}
		left := flow.Resend - int(a.now().Sub(cs.sentAt)/time.Second)
		if left > 0 {
			ui.Text(c, locales.CloudResendAfter(left)).FontSize(kit.FontBody).TextColor(p.Ink3)
			c.After(time.Second)
		} else if kit.AccentTextButton(c, locales.CloudResend()).Disabled(cs.busy).Clicked() {
			a.sendCode()
		}
		ui.Spacer(c)
		if cs.busy {
			a.spinner(c)
		}
		if kit.PrimaryButton(c, locales.CloudSignIn()).Disabled(cs.busy).Clicked() {
			a.finishCode()
		}
	})
}

// cloudBrowserWait: GitHub's or Google's page is open in the browser.
func (a *App) cloudBrowserWait(c *ui.Context) {
	cs := a.cloud
	flow := *cs.flow
	name := map[string]string{"github": "GitHub", "google": "Google"}[flow.Kind]
	a.waitLine(c, locales.CloudBrowserOpened(name))
	ui.Row(c).Gap(10).FillWidth().Children(func() {
		if kit.OutlineButton(c, locales.CommonCancel()).Clicked() {
			a.cancelSignIn()
		}
		ui.Spacer(c)
		if kit.OutlineButton(c, locales.CloudReopen()).Disabled(cs.busy).Clicked() {
			c.OpenURL(flow.URL)
		}
	})
}

// cloudTab is the account page in Settings.
func (a *App) cloudTab(c *ui.Context) {
	cs := a.cloud
	p := kit.Colors(c.Theme().Dark)
	if cs.session == nil {
		seatSection(c, locales.CloudSignInAccount(), "", func() {
			ui.Column(c).Padding(14).FillWidth().Children(func() { a.cloudSignIn(c) })
		})
		if cs.note != "" {
			ui.Text(c, sayM1Text(cs.note)).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		return
	}
	s := cs.session
	kit.SettingsSection(c, locales.CloudAccountTitle(), "", nil, func() {
		// The node writes Google's and GitHub's as "google: a***@gmail.com";
		// 登录方式 below says which, so the address stands alone. How this Mac
		// itself signed in is not a second 登录方式 row ( 实机: two rows
		// with one name read as a mistake).
		var ids []string
		for _, id := range cs.account.Identities {
			for _, kind := range []string{"google: ", "github: "} {
				id = strings.TrimPrefix(id, kind)
			}
			ids = append(ids, id)
		}
		who := s.Who
		if who == "device-code" || who == "另一台设备批准" { // l10n:content 兼容旧版保存的登录方式代码
			who = locales.CloudApproveOtherDevice()
		}
		account := kit.Fallback(strings.Join(ids, locales.CommonListSeparator()), kit.Fallback(who, locales.CloudSignedIn()))
		ui.Row(c).Padding(11, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Box(c).Size(30, 30).Radius(kit.RadiusControl).Background(p.Card2).Children(func() {
				ui.Icon(c, kit.IconPeople).FontSize(15).TextColor(p.Ink2).Margin(ui.Auto)
			})
			ui.Column(c).Gap(3).Grow(1).Shrink(1).Children(func() {
				ui.Text(c, account).FontSize(kit.FontBody).TextColor(p.InkStrong).SingleLine()
				ui.Text(c, locales.SettingsDevicesAccountNote()).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty()
			})
			chip, open := a.settingsMenuButton(c, "account", locales.SettingsMenuAccount(account))
			kit.ChipMenu(c, chip, open, func() {
				if kit.SettingsMenuDanger(c, locales.CloudSignOut(), locales.CloudSignOut()) {
					*open = false
					a.signOut()
				}
			})
		})
		kit.NavRule(c)
		a.cloudLogins(c)
		kit.NavRule(c)
		a.cloudApprove(c)
	})
	a.cloudHeyaSection(c)
	if cs.note != "" {
		ui.Text(c, sayM1Text(cs.note)).FontSize(kit.FontBody).TextColor(p.Ink2).Selectable()
	}
}

// cloudHeyaSection shows only when phones cannot reach this Mac for a
// reason they can act on: signed in already means its heya is in the
// account, so there is no join button.
// The page never says heya: people know Heya.
func (a *App) cloudHeyaSection(c *ui.Context) {
	cs := a.cloud
	if cs.joinErr == "" || cs.joining || cs.session.Joined {
		return
	}
	seatSection(c, locales.CloudUnreachableMac(), "", func() {
		kit.ErrorRowWith(c, sayM1Text(cs.joinErr), "", func() {
			if kit.OutlineButton(c, locales.CommonRetry()).Clicked() {
				a.joinHeya()
			}
		})
	})
}

// selfReach is this Mac's line in the devices list: whether phones can
// reach it yet.
func (a *App) selfReach() string {
	cs := a.cloud
	switch {
	case cs.session.Joined:
		return locales.CloudReachable()
	case cs.joinErr != "":
		return locales.CloudNotReachable()
	}
	return locales.CloudReaching()
}

// accountDevices is the list as shown: this Mac's heya is folded into this
// Mac's own row, one Mac, one row.
func (a *App) accountDevices() []cloud.Device {
	cs := a.cloud
	heya := ""
	if cs.session != nil && cs.session.Joined {
		heya = cs.session.HeyaDevice
	}
	out := make([]cloud.Device, 0, len(cs.devices))
	for _, d := range cs.devices {
		if heya != "" && d.ID == heya {
			continue
		}
		out = append(out, d)
	}
	return out
}

// cloudDevices is 我的设备: the main Mac's row, then the account's devices,
// this Mac first. Its 刷新 is the devices page's only one, so it rereads the
// main Mac too.
func (a *App) cloudDevices(c *ui.Context, standby appstate.StandbyView) {
	cs := a.cloud
	p := kit.Colors(c.Theme().Dark)
	note := locales.CloudDevicesNote(deviceCounts(a.accountDevices()))
	main := standby.Status != nil && standby.Status.ThisRuns
	kit.SettingsSection(c, locales.CloudDevices(), "", func() {
		if kit.OutlineButton(c, locales.CloudRefresh()).Disabled(cs.loading).Clicked() {
			a.refreshCloud()
			if !standby.Missing && !standby.Switching {
				ctx := a.context()
				a.run(func() { a.state.RefreshStandby(ctx) })
			}
		}
	}, func() {
		ui.Text(c, note).FillWidth().Padding(8, 14).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		kit.NavRule(c)
		if !standby.Missing {
			a.mainMacRows(c, standby, false)
			kit.NavRule(c)
		}
		switch {
		case cs.devicesErr != "" && len(cs.devices) == 0:
			kit.ErrorRowWith(c, cs.devicesErr, "", func() {
				if kit.OutlineButton(c, locales.CommonRetry()).Clicked() {
					a.refreshCloud()
				}
			})
			return
		case len(cs.devices) == 0:
			ui.Row(c).Padding(12, 14).Gap(8).AlignItems(ui.Center).Children(func() {
				a.spinner(c)
				ui.Text(c, locales.CloudLoadingDevices()).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
			return
		}
		for i, d := range sortDevices(a.accountDevices()) {
			if i > 0 {
				kit.NavRule(c)
			}
			a.cloudDeviceRow(c, d, main)
		}
		if cs.devicesErr != "" && len(cs.devices) > 0 {
			kit.NavRule(c)
			ui.Column(c).FillWidth().Padding(10, 14).Children(func() { kit.ErrorRow(c, cs.devicesErr) })
		}
	})
}

// main is set when this Mac is the main one: its row says so.
func (a *App) cloudDeviceRow(c *ui.Context, d cloud.Device, main bool) {
	cs := a.cloud
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
		if cs.renaming == d.ID {
			field := kit.FieldInput(c, &cs.renameText, locales.CloudNewName()).Grow(1).Label(locales.CloudNewName())
			if kit.PrimaryButton(c, locales.CommonSave()).Clicked() || field.Submitted() {
				a.renameDevice(d.ID, cs.renameText)
			}
			if kit.OutlineButton(c, locales.CommonCancel()).Clicked() {
				cs.renaming = ""
			}
			return
		}
		ui.Column(c).Gap(3).Grow(1).Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, d.Name).FontSize(kit.FontBody).TextColor(p.InkStrong)
				if d.Self {
					kit.Tag(c, locales.CloudThis())
					if main {
						kit.Tag(c, locales.CloudHost())
					}
				}
			})
			line := deviceLine(d)
			if d.Self {
				line = a.selfReach()
				if d.Added > 0 {
					line = locales.CloudDeviceAdded(line, time.UnixMilli(d.Added).Format("2006-01-02"))
				}
			}
			ui.Text(c, line).FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
		if d.Online {
			settingsStatus(c, locales.SettingsDeviceOnline(), "ok")
		}
		if kit.CompactOutlineButton(c, locales.CloudRename()).Clicked() {
			cs.renaming, cs.renameText = d.ID, d.Name
		}
		if !d.Self {
			chip, open := a.settingsMenuButton(c, "device:"+d.ID, locales.SettingsMenuDevice(d.Name))
			kit.ChipMenu(c, chip, open, func() {
				if kit.SettingsMenuAction(c, locales.CloudRename(), locales.CloudRename()) {
					*open = false
					cs.renaming, cs.renameText = d.ID, d.Name
				}
				if kit.SettingsMenuDanger(c, locales.CloudAccountRemoveDevice(), locales.CloudAccountRemoveDevice()) {
					*open = false
					a.removeDevice(d)
				}
			})
		}
	})
}

// deviceLine is what a device is, and since when it is in the account.
func deviceLine(d cloud.Device) string {
	kind := locales.CloudGenericDevice()
	switch d.Platform {
	case "ios":
		kind = "iPhone"
	case "android":
		kind = locales.CloudAndroid()
	case "mac":
		kind = "Mac"
	case "windows":
		kind = "Windows"
	}
	if d.Kind == "host" {
		if d.Platform != "windows" {
			kind = locales.CloudHostReachable()
		}
		if d.Online {
			kind = locales.CloudDeviceOnline(kind)
		}
	}
	if d.Added > 0 {
		kind = locales.CloudDeviceAdded(kind, time.UnixMilli(d.Added).Format("2006-01-02"))
	}
	return kind
}

// deviceCounts: 「手机 2 台，Mac 1 台。」 over the account.
// Every Mac row counts, so the number matches the list; devices that did not say what they are count as other.
func deviceCounts(devices []cloud.Device) string {
	var phones, macs, other int
	for _, d := range devices {
		switch {
		case d.Kind == "host", d.Self, d.Platform == "mac", d.Platform == "windows":
			macs++
		case d.Platform == "ios", d.Platform == "android":
			phones++
		case d.Platform == "":
			other++
		}
	}
	if len(devices) == 0 {
		return ""
	}
	return locales.CloudDeviceCounts(phones, macs, fmt.Sprint(other > 0), other)

}

// sortDevices: this Mac, then the Macs' heyas, then the phones, then the rest, as listed.
func sortDevices(devices []cloud.Device) []cloud.Device {
	rank := func(d cloud.Device) int {
		switch {
		case d.Self:
			return 0
		case d.Kind == "host":
			return 1
		case d.Platform == "ios", d.Platform == "android":
			return 2
		}
		return 3
	}
	out := make([]cloud.Device, 0, len(devices))
	for r := range 4 {
		for _, d := range devices {
			if rank(d) == r {
				out = append(out, d)
			}
		}
	}
	return out
}

// cloudAllowModal tells that a device joined the account (老板照 Ikaga 定:
// signing in is enough, it can use this Mac already). Escape, a click outside
// or 「知道了」 keeps it; it is listed with the
// account's devices, where it can be removed later.
func (a *App) cloudAllowModal(c *ui.Context) {
	cs := a.cloud
	if cs == nil || cs.allow == nil {
		return
	}
	q := *cs.allow
	p := kit.Colors(c.Theme().Dark)
	var answer *bool
	answered := false
	kit.ThemedDialog(c, &cs.allowOpen, func(panel ui.Element) {
		panel.Label(locales.CloudNewDevice())
		ui.Column(c).Width(400).Gap(10).Children(func() {
			ui.Text(c, locales.CloudDeviceJoined(q.Name)).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
			ui.Text(c, locales.CloudNewDeviceDetail()).
				FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
			ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
				// One filled button a dialog ( 细节普查 第 5 批): the way out
				// is an outline in the danger color, as a menu's 删除 is red.
				if kit.OutlineButton(c, locales.CloudNotMine()).TextColor(p.Danger).Clicked() {
					no := false
					answer, answered = &no, true
				}
				ok := kit.PrimaryButton(c, locales.CloudGotIt())
				ok.AutoFocus()
				if ok.Clicked() {
					yes := true
					answer, answered = &yes, true
				}
			})
		})
	})
	if answered || !cs.allowOpen {
		a.answerAllow(q, answer)
	}
}

// cloudApprove: a new iPhone or Mac (or `heya app cloud login`) shows a code;
// typed here, it says which device asks, then 批准 lets it in.
// 老板  要求默认展开；点击标题可收起，有待处理的码或响应时保持展开。
func (a *App) cloudApprove(c *ui.Context) {
	cs := a.cloud
	p := kit.Colors(c.Theme().Dark)
	open := !cs.approveFolded || cs.approveCode != "" || cs.asking != nil || cs.approving || cs.approveErr != "" || cs.approveNote != ""
	if ui.ButtonBase(c).Label(locales.CloudApproveDevice()).FillWidth().Children(func() {
		ui.Row(c).Padding(10, 14).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Text(c, locales.CloudApproveDevice()).FontSize(kit.FontBody).TextColor(p.Ink2).Grow(1)
			chevron := "›"
			if open {
				chevron = "⌄"
			}
			ui.Text(c, chevron).FontSize(kit.FontBody).TextColor(p.Ink3)
		})
	}).Clicked() {
		if open {
			cs.approveFolded, cs.approveCode, cs.asking, cs.approveErr, cs.approveNote = true, "", nil, "", ""
		} else {
			cs.approveFolded = false
		}
	}
	if !open {
		return
	}
	{
		ui.Column(c).Padding(2, 14, 12, 14).Gap(10).FillWidth().Children(func() {
			ui.Text(c, locales.CloudApproveDetail()).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
			if cs.asking != nil {
				asking := *cs.asking
				ui.Text(c, locales.CloudApproveQuestion(asking.Name, askingKind(asking))).
					FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty()
				ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
					if kit.PrimaryButton(c, locales.CloudApprove()).Disabled(cs.approving).Clicked() {
						a.answerApprove(true)
					}
					if kit.OutlineButton(c, locales.CloudDeny()).Disabled(cs.approving).Clicked() {
						a.answerApprove(false)
					}
					if cs.approving {
						a.spinner(c)
					}
				})
			} else {
				ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
					field := kit.FieldInput(c, &cs.approveCode, "ABCD-EFGH").Width(200).Label(locales.CloudLoginCode()).FontSize(kit.FontEmphasis)
					if kit.OutlineButton(c, locales.CloudView()).Disabled(cs.approving || cs.approveCode == "").Clicked() || field.Submitted() {
						a.showApproveCode()
					}
					if cs.approving {
						a.spinner(c)
					}
				})
			}
			if cs.approveErr != "" {
				kit.ErrorRow(c, sayM1Text(cs.approveErr))
			}
			if cs.approveNote != "" {
				ui.Text(c, sayM1Text(cs.approveNote)).FontSize(kit.FontBody).TextColor(p.Ink2)
			}
		})
	}
}

// signInGate is the whole window while Heya is signed out: a
// first-use card ( 第 5 批).
func (a *App) signInGate(c *ui.Context) {
	a.firstCard(c, true, func() {
		firstTitle(c, locales.CloudSignInTitle())
		a.cloudSignIn(c)
		if a.cloud.note != "" {
			firstNote(c, sayM1Text(a.cloud.note))
		}
	})
}

func cloudIntro(platform string) string {
	if platform == "windows" {
		return locales.CloudIntroWindows()
	}
	return locales.CloudIntro()
}
