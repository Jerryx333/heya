package main

import (
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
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
	resetAgreement(t, false)
	if agreementNeeded() {
		t.Fatal("the owner's build asked")
	}
	resetAgreement(t, true)
	if !agreementNeeded() {
		t.Fatal("a friend's build did not ask")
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
