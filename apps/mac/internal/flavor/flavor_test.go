package flavor

import (
	"os"
	"path/filepath"
	"testing"
)

func plist(t *testing.T, id string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "Info.plist")
	body := "<plist><dict>\n\t<key>CFBundleName</key>\n\t<string>x</string>\n\t<key>CFBundleIdentifier</key>\n\t<string>" + id + "</string>\n</dict></plist>"
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// Only the preview's own identifier makes a preview; Heya, mygo dev's and a
// missing plist are Heya.
func TestPreviewIsReadOffTheBundle(t *testing.T) {
	for id, want := range map[string]bool{PreviewID: true, HeyaID: false, "ai.heya.mac.dev": false, "ai.heya.mac.preview.x": false} {
		if got := plistIsPreview(plist(t, id)); got != want {
			t.Errorf("%s: preview %v, want %v", id, got, want)
		}
	}
	if plistIsPreview(filepath.Join(t.TempDir(), "none.plist")) {
		t.Error("no plist reads as preview")
	}
	if Preview() {
		t.Error("a test binary reads as preview")
	}
}

// The preview keeps nothing of Heya's: keychain, ~/.config and logs.
func TestPreviewKeepsItsOwnPlaces(t *testing.T) {
	if KeychainService() != HeyaID || ConfigDir() != "heya" || SupportDir() != "Heya" {
		t.Fatalf("Heya's places: %s %s %s", KeychainService(), ConfigDir(), SupportDir())
	}
	defer SetPreviewForTest(true)()
	if KeychainService() != PreviewID || ConfigDir() != "heya-preview" || SupportDir() != "Heya 预览" {
		t.Fatalf("preview's places: %s %s %s", KeychainService(), ConfigDir(), SupportDir())
	}
}
