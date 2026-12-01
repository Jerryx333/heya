package main

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/locales"
)

func resetAgreement(t *testing.T, friend bool) {
	t.Helper()
	was := friendEdition
	friendEdition = friend
	agreement.once, agreement.ok, agreement.path = sync.Once{}, false, filepath.Join(t.TempDir(), "agreement.json")
	t.Cleanup(func() { friendEdition = was; agreement.once, agreement.ok, agreement.path = sync.Once{}, false, "" })
}

// Only a friend's build asks; once agreed it does not ask again, a new version does.
func TestAgreementAsksOnceAVersion(t *testing.T) {
	if !strings.Contains(agreementText, "版本："+agreementVersion) {
		t.Fatalf("agreement.txt does not say version %s", agreementVersion)
	}
	if strings.TrimSpace(agreementText) != locales.In("zh-Hans").AgreementText() {
		t.Fatal("Chinese first-screen and DMG agreements differ")
	}
	for lang, version := range map[string]string{"zh-Hans": "版本：", "en": "Version: "} {
		text := locales.In(lang).AgreementText()
		for _, want := range []string{version + agreementVersion, "Apache-2.0", "/LICENSE"} {
			if !strings.Contains(text, want) {
				t.Errorf("%s agreement missing %q", lang, want)
			}
		}
	}
	resetAgreement(t, false)
	if agreementNeeded() {
		t.Fatal("the owner's build asked")
	}
	resetAgreement(t, true)
	if !agreementNeeded() {
		t.Fatal("a friend's build did not ask")
	}
	if err := os.WriteFile(agreement.path, []byte(`{"version":"2026-11-10","at":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	agreement.once, agreement.ok = sync.Once{}, false
	if !agreementNeeded() {
		t.Fatal("previous agreement version should require confirmation")
	}
	if err := agree(time.Now()); err != nil {
		t.Fatal(err)
	}
	path := agreement.path
	agreement.once, agreement.ok = sync.Once{}, false // the next start
	if agreementNeeded() {
		t.Fatal("asked again after agreeing")
	}
	agreement.once, agreement.ok = sync.Once{}, false
	agreement.path = path + ".other"
	if !agreementNeeded() {
		t.Fatal("no record, no question")
	}
}
