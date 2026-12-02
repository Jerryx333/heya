package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseSetupServiceArgs(t *testing.T) {
	const sid = "S-1-5-21-100"
	for _, tc := range []struct {
		input, verb, owner string
		stopHC             bool
	}{
		{"install-service", "install", "", false},
		{"install-service " + sid, "install", sid, false},
		{"uninstall-service", "uninstall", "", false},
		{"uninstall-service " + sid, "uninstall", sid, false},
		{"uninstall-service " + sid + " --stop-hc", "uninstall", sid, true},
		{input: "install-service " + sid + " --stop-hc"},
		{input: "uninstall-service --stop-hc"},
		{input: "uninstall-service invalid --stop-hc"},
		{input: "uninstall-service " + sid + " --unknown"},
		{input: "uninstall-service " + sid + " --stop-hc --stop-hc"},
	} {
		verb, owner, stopHC, valid := parseSetupServiceArgs(strings.Fields(tc.input))
		if verb != tc.verb || owner != tc.owner || stopHC != tc.stopHC || valid != (tc.verb != "") {
			t.Errorf("%q: got %q, %q, %t, %t", tc.input, verb, owner, stopHC, valid)
		}
	}
}

func TestUninstallElevatedService(t *testing.T) {
	const sid = "S-1-5-21-100"
	stopFailed := errors.New("could not stop hc")
	for _, tc := range []struct {
		name                      string
		stopHC, missing, tampered bool
		failure                   error
	}{
		{name: "task only"},
		{name: "stop hc", stopHC: true},
		{name: "stop failure", stopHC: true, failure: stopFailed},
		{name: "missing engine", stopHC: true, missing: true},
		{name: "invalid release", stopHC: true, tampered: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			home := filepath.Join(root, "heya")
			commit := strings.Repeat("a", 40)
			id := "v1.2.3-" + commit
			dir := filepath.Join(root, "versions", id)
			write := func(path, content string) {
				t.Helper()
				if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(content), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if !tc.missing {
				for _, name := range []string{"Heya.exe", "engine/node.exe", "engine/heya/bin/heya-bootstrap.mjs"} {
					write(filepath.Join(dir, name), name)
				}
				if _, err := writeRelease(dir, "1.2.3", commit, localReleasePath); err != nil {
					t.Fatal(err)
				}
				write(filepath.Join(root, "active.json"), fmt.Sprintf(`{"active":%q,"previous":null,"pending":null,"generation":1}`, id))
				if tc.tampered {
					write(filepath.Join(dir, "engine", "node.exe"), "tampered")
				}
			}
			unregistered, ran := false, false
			err := uninstallElevatedService(root, sid, tc.stopHC, func(gotRoot, gotHome, verb, owner string) error {
				if gotRoot != root || gotHome != home || verb != "uninstall" || owner != sid || unregistered {
					t.Fatalf("unexpected task call: %q %q %q %q", gotRoot, gotHome, verb, owner)
				}
				unregistered = true
				return nil
			}, localReleasePath, func(found installation, verb string, stopHC bool) error {
				if !unregistered || ran || found.HeyaHome != home || found.Directory != dir || verb != "uninstall" || !stopHC {
					t.Fatalf("unexpected engine call: %+v %q %t", found, verb, stopHC)
				}
				ran = true
				return tc.failure
			})
			if !errors.Is(err, tc.failure) || !unregistered || ran != (tc.stopHC && !tc.missing && !tc.tampered) {
				t.Fatalf("unregistered=%t ran=%t err=%v", unregistered, ran, err)
			}
		})
	}
}
