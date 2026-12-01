package cloudusers

import (
	"heya/apps/desktop/internal/heyaapi"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/i18n"
)

// The account and the Mac this Heya is signed in to are marked and come first.
func TestCloudUserRowsSelf(t *testing.T) {
	now := time.Date(2026, 11, 11, 18, 0, 0, 0, time.Local)
	seen := now.Add(-time.Hour)
	rows := cloudUserRows([]heyaapi.CloudUser{
		{ID: "u_a", Identities: []string{"z***@x.com", "google: Z***@x.com"}, Devices: []heyaapi.CloudUserDevice{{ID: "d_1", Name: "A", LastSeen: &seen}}},
		{ID: "u_b", Identities: []string{"github: me"}, Devices: []heyaapi.CloudUserDevice{{ID: "d_2", Kind: "host", Name: "B"}, {ID: "d_3", Name: "C"}}},
	}, "u_b", []string{"d_x", "d_2"})
	if len(rows) != 2 || !rows[0].self || rows[0].title != "me" || rows[1].self {
		t.Fatalf("rows %+v", rows)
	}
	if rows[1].title != "z***@x.com" || !slices.Equal(rows[1].signIn, []string{"邮箱登录", "Google 登录"}) {
		t.Fatalf("同一个邮箱两种登法：%q %v", rows[1].title, rows[1].signIn)
	}
	if d := rows[0].devices; len(d) != 2 || !d[0].self || d[0].kind != "Mac" || !d[0].host || d[1].self {
		t.Fatalf("devices %+v", rows[0].devices)
	}
}

func TestAgoText(t *testing.T) {
	now := time.Date(2026, 11, 10, 18, 0, 0, 0, time.Local)
	for _, c := range []struct {
		at   time.Time
		want string
	}{{now.Add(-time.Minute), "刚刚"}, {now.Add(-30 * time.Minute), "30 分钟前"}, {now.Add(-5 * time.Hour), "今天 13:00"}, {now.AddDate(-1, 0, 0), "11-10 18:00"}} {
		if got := agoText(c.at, now); got != c.want {
			t.Errorf("%v: %q, want %q", c.at, got, c.want)
		}
	}
}

func TestAndroidDevicePresentation(t *testing.T) {
	for _, lang := range []string{"zh-Hans", "en"} {
		t.Run(lang, func(t *testing.T) {
			i18n.SetLocaleFunc(func() string { return lang })
			t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return "" }) })
			live, removed := foldUserDevices([]heyaapi.CloudUserDevice{{ID: "phone", Kind: "client", Platform: "android", Name: "Pixel"}}, nil)
			if len(live) != 1 || live[0].kind != "Android" || live[0].host || len(removed) != 0 {
				t.Errorf("foldUserDevices = %+v, %v", live, removed)
			}
		})
	}
}
