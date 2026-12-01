// Package flavor tells Heya from Heya 预览: the same code built by
// scripts/build-preview.sh under the identifier ai.heya.mac.preview, installed
// beside Heya to show the owner a branch's look on real tasks. The preview
// keeps nothing of Heya's: a keychain service, a ~/.config directory and a log
// directory of its own, no global shortcut, and Settings that only shows what
// would change heya's own settings.
//
// Which one runs is read off the bundle's Info.plist, not a build flag: mygo
// build takes no ldflags, and the identifier is what macOS itself keeps the
// two apart by (window state, notifications, Launch Services).
package flavor

import (
	"os"
	"path/filepath"
	"regexp"
	"sync"
)

// The two identifiers. `mygo dev` (ai.heya.mac.dev) counts as Heya.
const (
	HeyaID    = "ai.heya.mac"
	PreviewID = "ai.heya.mac.preview"
)

var (
	once    sync.Once
	preview bool
	forced  *bool
)

var bundleID = regexp.MustCompile(`<key>CFBundleIdentifier</key>\s*<string>([^<]*)</string>`)

// readPreview reads Contents/Info.plist beside the running executable
// (Contents/MacOS/<name>); anything else (tests, go run) is Heya.
func readPreview() bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	return plistIsPreview(filepath.Join(filepath.Dir(exe), "..", "Info.plist"))
}

func plistIsPreview(path string) bool {
	raw, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	m := bundleID.FindSubmatch(raw)
	return m != nil && string(m[1]) == PreviewID
}

// Preview says whether this is Heya 预览.
func Preview() bool {
	if forced != nil {
		return *forced
	}
	once.Do(func() { preview = readPreview() })
	return preview
}

// SetPreviewForTest makes Preview answer on; the returned func undoes it.
// Tests only: the app's tests and this package's share it, so it cannot live
// in a _test.go file (deadcode lists it; kept on purpose).
func SetPreviewForTest(on bool) func() {
	old := forced
	forced = &on
	return func() { forced = old }
}

// KeychainService is the keychain service the credentials are kept under.
func KeychainService() string {
	if Preview() {
		return PreviewID
	}
	return HeyaID
}

// ConfigDir is the directory name under ~/.config for Heya's own files
// (theme, drafts, shortcuts, credentials for the unsigned build…).
func ConfigDir() string {
	if Preview() {
		return "heya-preview"
	}
	return "heya"
}

// SupportDir is the directory name under ~/Library/Application Support for
// the logs.
func SupportDir() string {
	if Preview() {
		return "Heya 预览" // l10n:content the preview's directory name, as the owner named it
	}
	return "Heya"
}
