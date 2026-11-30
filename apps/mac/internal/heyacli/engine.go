package heyacli

import (
	"bytes"
	"encoding/xml"
	"os"
	"path/filepath"
)

// Engine is a node and the heya checkout it runs: what Heya runs heya's
// command line with.
type Engine struct {
	Node    string
	Entry   string
	HeyaHome string
	Repo    string // heya's source: Repo/src/cli.ts
	// Bundled is the engine inside Heya.app (Contents/Resources/engine).
	Bundled bool
}

// CLI is heya's command line entry.
func (e Engine) CLI() string {
	if e.Entry != "" {
		return e.Entry
	}
	return filepath.Join(e.Repo, "src", "cli.ts")
}

// Where says where to look; the zero value is this Mac and this program.
type Where struct {
	Home       string              // "" is the user's home
	Executable string              // "" is this program
	Getenv     func(string) string // nil is os.Getenv
}

// DaemonPlist is heya's LaunchAgent: what starts the daemon at login.
func DaemonPlist(home string) string {
	return filepath.Join(home, "Library", "LaunchAgents", "ai.heya.daemon.plist")
}

// HomeDir is the home the paths are under.
func (w Where) HomeDir() string {
	if w.Home != "" {
		return w.Home
	}
	home, _ := os.UserHomeDir()
	return home
}

// Program is the running app's executable, links resolved.
func (w Where) Program() string {
	exe := w.Executable
	if exe == "" {
		exe, _ = os.Executable()
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		return real
	}
	return exe
}

// Bundled is the engine inside the app this program is, when it carries one:
// Contents/MacOS/Heya beside Contents/Resources/engine/{node,heya}.
func (w Where) Bundled() (Engine, bool) {
	exe := w.Program()
	if exe == "" {
		return Engine{}, false
	}
	dir := filepath.Join(filepath.Dir(filepath.Dir(exe)), "Resources", "engine")
	e := Engine{Node: filepath.Join(dir, "node"), Repo: filepath.Join(dir, "heya"), Bundled: true}
	if !isFile(e.Node) || !isFile(e.CLI()) {
		return Engine{}, false
	}
	return e, true
}

// Locate finds the heya to run, first found:
//  1. the heya heya's LaunchAgent starts: the daemon that runs, so a command
//     is answered by the same heya (the owner's checkout, or a friend's
//     Heya.app once set up);
//  2. the engine inside Heya.app;
//  3. the owner's checkout with Homebrew's node, as before.
//
// HEYA_MAC_NODE and HEYA_MAC_REPO, when set, name the node or the checkout
// outright (tests, development).
func (w Where) locateMac() Engine {
	home := w.HomeDir()
	located := Engine{Node: "/opt/homebrew/bin/node", Repo: filepath.Join(home, "code", "ai", "heya")}
	if e, ok := w.daemon(home); ok {
		located = e
	} else if e, ok := w.Bundled(); ok {
		located = e
	}
	getenv := w.Getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	if node := getenv("HEYA_MAC_NODE"); node != "" {
		located.Node, located.Bundled = node, false
	}
	if repo := getenv("HEYA_MAC_REPO"); repo != "" {
		located.Repo, located.Bundled = repo, false
	}
	return located
}

// daemon is the node and checkout in the daemon's LaunchAgent, while both
// are still there (an app moved after setup leaves them dangling).
func (w Where) daemon(home string) (Engine, bool) {
	data, err := os.ReadFile(DaemonPlist(home))
	if err != nil {
		return Engine{}, false
	}
	args := programArguments(data)
	if len(args) < 2 || filepath.Base(args[1]) != "cli.ts" || filepath.Base(filepath.Dir(args[1])) != "src" {
		return Engine{}, false
	}
	e := Engine{Node: args[0], Repo: filepath.Dir(filepath.Dir(args[1]))}
	if !isFile(e.Node) || !isFile(e.CLI()) {
		return Engine{}, false
	}
	if bundled, ok := w.Bundled(); ok && samePath(bundled.Repo, e.Repo) {
		e.Bundled = true
	}
	return e, true
}

// programArguments reads ProgramArguments out of a LaunchAgent's plist.
func programArguments(data []byte) []string {
	d := xml.NewDecoder(bytes.NewReader(data))
	want := false
	for {
		token, err := d.Token()
		if err != nil {
			return nil
		}
		start, ok := token.(xml.StartElement)
		if !ok {
			continue
		}
		switch {
		case start.Name.Local == "key":
			var key string
			if d.DecodeElement(&key, &start) != nil {
				return nil
			}
			want = key == "ProgramArguments"
		case want && start.Name.Local == "array":
			var array struct {
				Strings []string `xml:"string"`
			}
			if d.DecodeElement(&array, &start) != nil {
				return nil
			}
			return array.Strings
		default:
			want = false
		}
	}
}

func isFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}

func samePath(a, b string) bool {
	ra, errA := filepath.EvalSymlinks(a)
	rb, errB := filepath.EvalSymlinks(b)
	if errA != nil || errB != nil {
		return filepath.Clean(a) == filepath.Clean(b)
	}
	return ra == rb
}

// Locate returns the engine used by callers that probe its availability.
func (w Where) Locate() Engine {
	e, _ := w.locate()
	return e
}
