package main

import (
	"encoding/json"
	"os"
	"testing"

	"heya/apps/desktop/internal/credfile"
	"heya/apps/desktop/internal/keychain"
)

// The logs name the version (applog.Build): it is the one the App is built
// as, and the one updates compare (scripts/build-dist.sh, AGENTS.md).
func TestAppVersionIsMygoJSONs(t *testing.T) {
	data, err := os.ReadFile("mygo.json")
	if err != nil {
		t.Fatal(err)
	}
	var config struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(data, &config); err != nil {
		t.Fatal(err)
	}
	if appVersion != config.Version {
		t.Fatalf("appVersion is %s, mygo.json says %s", appVersion, config.Version)
	}
}

// Only a build that says so keeps the credentials in a file: the owner's
// keep them in the keychain.
func TestCredentialsStayInTheKeychainUnlessTheBuildSaysSo(t *testing.T) {
	if credentialsInFile {
		t.Fatal("credentialsInFile is set in the source")
	}
	if _, ok := credentialStore().(*keychain.Store); !ok {
		t.Fatalf("store is %T", credentialStore())
	}
}

// Heya for friends keeps them in its own directory, and in the keychain
// when there is no home to put it in, never in one others may share.
func TestCredentialsInAFileNeedAHome(t *testing.T) {
	credentialsInFile = true
	t.Cleanup(func() { credentialsInFile = false })
	t.Setenv("HOME", t.TempDir())
	if _, ok := credentialStore().(*credfile.Store); !ok {
		t.Fatalf("with a home: %T", credentialStore())
	}
	for _, home := range []string{"", "relative/home"} {
		t.Setenv("HOME", home)
		if _, ok := credentialStore().(*keychain.Store); !ok {
			t.Errorf("HOME=%q: %T", home, credentialStore())
		}
	}
}
