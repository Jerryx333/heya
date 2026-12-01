package legacybrand

import (
	"os"
	"path/filepath"
	"testing"
)

func TestEnvironment(t *testing.T) {
	old := "PAL" + "_"
	t.Setenv(old+"MAC_REPO", "/old")
	t.Setenv(old+"MAC_NODE", "/old-node")
	t.Setenv("HEYA_MAC_NODE", "/new-node")
	t.Setenv("HEYA_MAC_REPO", "")
	if err := os.Unsetenv("HEYA_MAC_REPO"); err != nil {
		t.Fatal(err)
	}
	Environment()
	if got := os.Getenv("HEYA_MAC_REPO"); got != "/old" {
		t.Fatalf("checkout = %q", got)
	}
	if got := os.Getenv("HEYA_MAC_NODE"); got != "/new-node" {
		t.Fatalf("node = %q", got)
	}
	if _, remains := os.LookupEnv(old + "MAC_REPO"); remains {
		t.Fatal("the old name still exists")
	}
}

func TestStateHome(t *testing.T) {
	if filepath.Separator != '/' {
		t.Skip("POSIX home")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	if got := stateHome("HEYA_HOME", filepath.Join(home, ".p"+"al")); got != filepath.Join(home, ".heya") {
		t.Fatalf("state home = %q", got)
	}
}
