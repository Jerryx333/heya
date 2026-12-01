//go:build !js

package main

import (
	_ "embed"
	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/internal/legacybrand"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/egoist/mygo"

	"heya/apps/desktop/internal/applog"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

//go:embed resources/icon.png
var desktopIcon []byte

// The desktop App; main_web.go is the website's demo.
func main() {
	legacybrand.Environment()
	mygo.App.SetName("Heya")
	if runtime.GOOS == "windows" {
		// mygo restores the existing window on a repeated launch. Its socket
		// is best effort; the file lock also covers long temp paths and races.
		if !mygo.App.RequestSingleInstanceLock() {
			return
		}
		release, err := lockWindowsDesktop(filepath.Dir(applog.Dir()))
		if err != nil {
			log.Printf("heya: desktop instance: %v", err)
			return
		}
		if release == nil {
			return
		}
		defer release()
	}
	a := newApp()
	if runtime.GOOS == "windows" {
		mygo.App.OnSecondInstance(func([]string, string) { a.openMain() })
	}
	a.onSignals()
	if a.logs != nil {
		go a.watchFrames()
	}
	a.updates = a.useUpdates()
	mygo.App.SetMenu(a.appMenu(a.updates))
	// Closing the last window keeps the app in the menu bar.
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		main := a.mainWindow()
		if !hasVisibleWindows || a.taskIsland.visible && (main == nil || !main.IsVisible()) {
			a.openMain()
		}
	})
	mygo.App.OnBeforeQuit(func(*mygo.QuitEvent) { a.setQuitting(true) })
	// The windows are closed: the words they held last go to disk now.
	mygo.App.OnWillQuit(func(*mygo.QuitEvent) {
		a.keepDrafts()
		a.drafts.flush()
	})
	mygo.App.OnNotificationClick(a.notificationClicked)
	mygo.App.OnLocaleChanged(func(string) { a.relabel() })
	heyaapi.Language = mygo.App.Locale
	// GitHub and Google sign-ins come back as heya://login?r=….
	mygo.App.OnOpenURL(a.oauthURL)
	mygo.App.OnDidBecomeActive(func() { a.setFront(true) })
	mygo.App.OnDidResignActive(func() { a.setFront(false) })
	a.hideHeya = mygo.App.Hide
	mygo.App.WhenReady(func() {
		if runtime.GOOS == "windows" {
			if err := mygo.App.Dock.SetIcon(desktopIcon); err != nil {
				a.log.Warn("could not set Windows window icon", "error", err)
			}
		}
		a.ready()
		// Heya 预览 takes no global shortcut: Heya beside it keeps its own.
		if !flavor.Preview() {
			a.startMainShortcut(mygo.GlobalShortcut.Register, mygo.GlobalShortcut.Unregister)
		}
	})
	if err := mygo.App.Run(); err != nil {
		a.log.Error("app run", "err", err)
		log.Fatal(err)
	}
	a.log.Info("quit")
}

func newApp() *App {
	home, _ := os.UserHomeDir()
	logs, err := applog.Open(applog.Dir(), applog.Build(appVersion), filepath.Join(home, "Library", "Logs", "DiagnosticReports"), nil)
	// Heya for friends signed with the Developer ID takes what an ad-hoc
	// version kept in files into the keychain first (credentials.go).
	moveErr := moveCredentialFiles()
	deps := appstate.Deps{Store: credentialStore()}
	// The cloud account's key, once signed in, is the one Heya pairs with.
	blob := cloudBlob()
	deps.GenerateKey = cloudKey(blob)
	if runtime.GOOS == "windows" {
		deps.CloudPairDevice = cloudPairDevice(blob)
	}
	if err == nil {
		deps.Log = logs.Log
	} else {
		log.Printf("heya: logs: %v", err)
	}
	var a *App
	deps.RelayActivationRequired = func(started time.Time) { a.relayActivationRequired(started) }
	a = newAppWith(deps)
	a.desktop = true
	if hasGhostty() {
		a.automation = automationStatus
	}
	if runtime.GOOS == "windows" {
		a.cloud = newCloudState(blob, a.log)
	} else {
		a.cloud = newCloudState(blob)
	}
	a.observeCloudActivation()
	a.drafts = &draftFile{path: defaultDraftsFile()}
	a.reports, a.crashChoiceFile = reportURL, defaultCrashChoiceFile()
	if err == nil {
		a.logs, a.log, a.logDir = logs, logs.Log, logs.Dir
	}
	if moveErr != nil {
		a.log.Error("credentials: keep the files, the keychain did not take them", "err", moveErr)
	}
	return a
}
