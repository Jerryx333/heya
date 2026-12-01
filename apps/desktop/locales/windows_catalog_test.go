package locales

import (
	"encoding/json"
	"io/fs"
	"regexp"
	"strings"
	"testing"
)

func TestWindowsCatalogDoesNotRenderMacCopy(t *testing.T) {
	catalog, err := windowsCatalog()
	if err != nil {
		t.Fatal(err)
	}
	// The onboarding Move card and these two system-specific tasks are only used
	// by the Mac guide and starters. "Machine" is an ordinary English word.
	exceptions := map[string]string{
		"onboardingMoveNote": "Mac setup guide only",
		"startersPrompt2":    "Mac-only LaunchAgents check",
		"startersPrompt3":    "Mac-only Applications inventory",
	}
	mac := regexp.MustCompile(`\bMac(?:s|OS)?\b`)
	for _, lang := range catalog.Languages() {
		name := lang + ".json"
		text, err := fs.ReadFile(platformFiles{files}, name)
		if err != nil {
			t.Fatal(err)
		}
		var entries map[string]json.RawMessage
		if err := json.Unmarshal(text, &entries); err != nil {
			t.Fatal(err)
		}
		for key, raw := range entries {
			if strings.HasPrefix(key, "@") {
				continue
			}
			var source string
			if err := json.Unmarshal(raw, &source); err != nil {
				t.Fatal(err)
			}
			if exceptions[key] != "" {
				continue
			}
			rendered := catalog.Format(lang, key, nil)
			if mac.MatchString(source) || mac.MatchString(rendered) {
				t.Errorf("%s/%s still contains platform copy: %q", lang, key, rendered)
			}
		}
	}
}

func TestWindowsProviderDeleteDescribesPrivateStorage(t *testing.T) {
	catalog, err := windowsCatalog()
	if err != nil {
		t.Fatal(err)
	}
	for lang, want := range map[string]string{"en": "API key stored on this computer", "zh-Hans": "这台电脑保存的 API 密钥"} {
		if got := catalog.Format(lang, "aiDetailDeleteDetail", nil); !strings.Contains(got, want) {
			t.Errorf("%s: %q", lang, got)
		}
	}
}

func TestWindowsCatalogPreservesLocalizedPairingDetail(t *testing.T) {
	catalog, err := windowsCatalog()
	if err != nil {
		t.Fatal(err)
	}
	for lang, want := range map[string]string{
		"zh-Hans": "Heya 没有确认这台电脑：detail",
		"en":      "Heya didn’t confirm this computer: detail",
	} {
		if got := catalog.Format(lang, "stateMacUnconfirmedDetail", map[string]any{"detail": "detail"}); got != want {
			t.Errorf("%s got %q, want %q", lang, got, want)
		}
	}
}
