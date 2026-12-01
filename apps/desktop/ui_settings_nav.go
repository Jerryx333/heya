package main

import (
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Settings' sections down a column of their own: grouped under
// small grey headings, the check-up and feedback fixed at the foot above the
// one rule in the column.

// settingsInfo is a section's icon and the line under its title in the page
// header.
type settingsInfo struct {
	icon *ui.SVG
	note string
	sync string // what follows to the account's other computers and what stays here
}

// Lucide's shapes (ISC), drawn as plain line icons: the accent while the
// section is open, the theme's quiet ink otherwise.
func settingsInfos() map[string]settingsInfo {
	return map[string]settingsInfo{
		tabAIs:         {kit.Svg(`<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>`), locales.SettingsNavAiNote(), locales.SettingsSyncAi()}, // Lucide's bot
		tabSkills:      {iconSkills, locales.SettingsPageSkillsNote(), locales.SettingsSyncSkills()},
		tabCloudUsers:  {kit.Svg(`<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>`), locales.SettingsPageUsersNote(), ""},
		tabPermissions: {kit.Svg(`<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>`), locales.SettingsPagePermissionsNote(), locales.SettingsSyncLocal()},
		tabAppearance:  {kit.Svg(`<path d="M14 17H5"/><path d="M19 7h-9"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>`), locales.SettingsPageGeneralNote(), locales.SettingsSyncGeneral()},
		tabDevices:     {kit.Svg(`<path d="M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z"/><path d="M20.054 15.987H3.946"/>`), locales.SettingsPageDevicesNote(), locales.SettingsSyncLocal()},
		tabFeedback:    {kit.Svg(`<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>`), locales.SettingsPageCheckupNote(), locales.SettingsSyncFeedback()},
	}
}

const settingsSideWidth = 196

// settingsSidebar is the column of sections. 干活, 账号和设备 and 偏好 are
// groups under a small heading, with no rules between them; 体检和反馈 is
// fixed at the foot above the column's one hairline, and 完整记录 stays under
// it.
func (a *App) settingsSidebar(c *ui.Context, tabs []string, chosen *int) {
	p := kit.Colors(c.Theme().Dark)
	index := map[string]int{}
	for i, tab := range tabs {
		index[tab] = i
	}
	ui.Column(c).Width(settingsSideWidth).Shrink(0).FillHeight().Padding(0, 12, 12, 16).Background(p.Nav).Children(func() {
		ui.Text(c, locales.SettingsNavTitle()).FontSize(kit.FontTitle).Bold().TextColor(p.InkStrong).Padding(0, 8, 12, 10)
		bar := ui.TabsBase(c, chosen, len(tabs))
		bar.List.Column().FocusGroup(ui.Vertical).FillWidth().Grow(1).Gap(2).Label(locales.SettingsNavTabs()).Children(func() {
			item := func(tab string) {
				i, ok := index[tab]
				if !ok {
					return
				}
				label := settingsTabNames()[tab]
				text := label
				if tab == tabFeedback {
					text = locales.SettingsNavCheckup()
				}
				row := bar.Tab(i).FillWidth().Padding(6, 8).Gap(10).AlignItems(ui.Center).Radius(kit.RadiusControl).Label(label)
				color := p.Ink2
				switch {
				case i == *chosen:
					row.Background(p.AccentSoft)
					color = p.Accent
				case row.Hovered():
					row.Background(p.Card2)
					color = p.Ink
				}
				row.Children(func() {
					ui.Icon(c, settingsInfos()[tab].icon).FontSize(16).TextColor(color)
					ui.Text(c, text).FontSize(kit.FontBody).TextColor(color).Grow(1).SingleLine()
				})
			}
			heading := func(name string) {
				ui.Text(c, name).FillWidth().FontSize(kit.FontCaption).TextColor(p.Ink3).Padding(8, 8, 4, 10)
			}
			heading(locales.SettingsNavWork())
			item(tabAIs)
			item(tabSkills)
			if hasAny(tabs, tabDevices, tabCloudUsers, tabPermissions) {
				heading(locales.SettingsNavAccounts())
				item(tabDevices)
				item(tabCloudUsers)
				item(tabPermissions)
			}
			heading(locales.SettingsNavPreferences())
			item(tabAppearance)
			ui.Box(c).Grow(1)
			if _, ok := index[tabFeedback]; ok {
				ui.Box(c).FillWidth().Height(1).Margin(6, 8).Background(p.Line)
				item(tabFeedback)
			}
		})
	})
}

func hasAny(tabs []string, want ...string) bool {
	for _, tab := range tabs {
		for _, w := range want {
			if tab == w {
				return true
			}
		}
	}
	return false
}

// fullRecordLink: 完整记录, the whole chat with Heya, from the foot of the
// column: it opens in the main window, brought to the front.
func (a *App) fullRecordLink(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	row := ui.ButtonBase(c).FillWidth().Padding(8, 8).Radius(kit.RadiusControl).Label(locales.SettingsNavFullRecord()).
		Tooltip(locales.SettingsNavFullRecordHint())
	color := p.Ink2
	if row.Hovered() {
		row.Background(p.Card2)
		color = p.Ink
	}
	row.Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Center).Grow(1).Children(func() {
			ui.Icon(c, kit.IconChat).FontSize(15).TextColor(color)
			ui.Text(c, locales.SettingsNavFullRecord()).FontSize(kit.FontBody).TextColor(color).Grow(1)
			ui.Text(c, "›").FontSize(kit.FontBody).TextColor(p.Ink3)
		})
	})
	if row.Clicked() {
		a.selectChat()
		a.showMain()
	}
}

// settingsHeadingTitle is the heading's tile, name and note, growing to fill
// its row; the AI page puts its segments at the row's end.
func settingsHeadingTitle(c *ui.Context, p kit.Palette, tab string) {
	ui.Row(c).Grow(1).Gap(12).AlignItems(ui.Center).Children(func() {
		ui.Box(c).Size(34, 34).Radius(kit.RadiusBox).Background(p.Accent).Shrink(0).Children(func() {
			ui.Icon(c, settingsInfos()[tab].icon).FontSize(17).TextColor(p.OnAccent).Margin(ui.Auto)
		})
		ui.Column(c).Gap(2).Grow(1).Children(func() {
			ui.Text(c, settingsTabNames()[tab]).FontSize(kit.FontSection).Bold().TextColor(p.InkStrong)
			if note := settingsInfos()[tab].note; note != "" {
				ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
			}
			if sync := settingsInfos()[tab].sync; sync != "" {
				ui.Text(c, sync).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
			}
		})
	})
}

// tint is ground with share of color laid over it, opaque.
func tint(ground, color ui.Color, share float32) ui.Color {
	m := func(a, b uint8) uint8 { return uint8(float32(a)*(1-share) + float32(b)*share + 0.5) }
	return ui.RGBA(m(ground.R, color.R), m(ground.G, color.G), m(ground.B, color.B), 1)
}
