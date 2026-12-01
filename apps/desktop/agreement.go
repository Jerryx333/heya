package main

import (
	_ "embed"
	"encoding/json"
	"os"
	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/locales"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// Heya for friends opens on its license agreement until the friend agrees to this version
// of it. The same text is in the disk image (build-dist.sh).

//go:embed agreement.txt
var agreementText string

// agreementVersion: a new one asks again. It is the "版本" line of agreement.txt.
const agreementVersion = "2026-12-01"

// friendEdition: set by dist_build.go (build-dist.sh); the owner's builds do not ask.
var friendEdition bool

var agreement struct {
	once sync.Once
	mu   sync.Mutex
	ok   bool
	path string // tests replace it
}

// defaultAgreementFile is ~/.config/heya/agreement.json, by the theme.
func defaultAgreementFile() string {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "agreement.json")
}

type agreedRecord struct {
	Version string `json:"version"`
	At      int64  `json:"at"`
}

func agreementPath() string {
	if agreement.path != "" {
		return agreement.path
	}
	return defaultAgreementFile()
}

// agreementNeeded: this build asks, and this version was not agreed to here.
func agreementNeeded() bool {
	if !friendEdition {
		return false
	}
	agreement.once.Do(func() {
		var r agreedRecord
		if data, err := os.ReadFile(agreementPath()); err == nil && json.Unmarshal(data, &r) == nil {
			agreement.ok = r.Version == agreementVersion
		}
	})
	agreement.mu.Lock()
	defer agreement.mu.Unlock()
	return !agreement.ok
}

// agree records the friend's yes. A record that cannot be written still lets them on
// this time; they are asked again at the next start.
func agree(now time.Time) error {
	agreement.mu.Lock()
	agreement.ok = true
	agreement.mu.Unlock()
	path := agreementPath()
	if path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	data, _ := json.Marshal(agreedRecord{Version: agreementVersion, At: now.Unix()})
	return os.WriteFile(path, append(data, '\n'), 0o600)
}

// agreementView is the whole window until the friend agrees; no quits Heya.
// It is a first-use card ( 第 5 批): the terms in a box of their own
// that scrolls, the answer under it.
func (a *App) agreementView(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	a.firstCard(c, true, func() {
		title, body, _ := strings.Cut(locales.AgreementText(), "\n")
		firstTitle(c, title)
		ui.Scroll(c).FillWidth().Height(300).Background(p.Card2).Radius(kit.RadiusControl).Border(1, p.Line).Children(func() {
			ui.Column(c).FillWidth().Padding(14, 16).Children(func() {
				ui.Text(c, strings.TrimSpace(body)).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.55).Pretty().Selectable()
			})
		})
		ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Spacer(c)
			if kit.OutlineButton(c, locales.AgreementDisagree()).Clicked() {
				mygo.App.Quit()
			}
			if kit.PrimaryButton(c, locales.AgreementAgree()).Clicked() {
				if err := agree(a.now()); err != nil {
					a.log.Info("agreement not recorded", "error", err.Error())
				}
				a.stateChanged()
			}
		})
	})
}
