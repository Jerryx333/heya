package main

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// The task page's terminal: Open in Terminal takes
// it over by hand. Heya shows no copy of the screen (老板 「这里没必要
// 预览，只保留一个打开按钮就可以了」): heya is asked how to attach only on
// the click.

// clearTaskTerminalError drops why the last open failed: the page left,
// the window closed.
func (a *App) clearTaskTerminalError() { a.taskTermErrID, a.taskTermErr = 0, "" }

// openTaskTerminal reads task id's terminal once and attaches to it in
// Ghostty, or Terminal without it, through a one-off.command file that
// removes itself. Terminal opens the file (no Apple Events, so no automation
// prompt); Ghostty asks to confirm every file it opens, so it is told over
// AppleScript instead, which macOS asks about once (老板 「都会弹出这个，
// 可以去掉吗」). The window starts in the task's dir, so Ghostty's Cmd+D
// splits and Cmd+T tabs open a shell there.
func (a *App) openTaskTerminal(id int64, dir string) {
	a.taskTermOpening, a.taskTermErrID, a.taskTermErr = id, 0, ""
	ctx := a.context()
	a.run(func() {
		screen, err := a.state.ReadTaskTerminal(ctx, id)
		why := ""
		switch {
		case err != nil:
			why = deferredText("taskTerminalReadFailed", map[string]any{"detail": err.Error()})
		case screen.State != "live":
			why = deferredText("taskTerminalNotRunning", map[string]any{"status": taskStatusWord(screen.Status)})
		default:
			var command string
			if command, why = attachCommand(screen, localHost()); why == "" {
				if screen.Machine != nil {
					dir = "" // on the other Mac
				}
				if err := openInTerminal(command, screen.Terminal, dir); err != nil {
					why = deferredText("taskTerminalOpenFailed", map[string]any{"detail": err.Error()})
				}
			}
		}
		a.uiUpdate(func() {
			if a.taskTermOpening == id {
				a.taskTermOpening = 0
			}
			if why != "" {
				a.taskTermErrID, a.taskTermErr = id, why
			}
		})
	})
}

var (
	hcName   = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)
	hcBin    = regexp.MustCompile(`^/[A-Za-z0-9._/-]+$`)
	sshAlias = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`)
)

// attachCommand is the shell line that attaches to the terminal from this
// Mac, or why it cannot: Heya talks to heya on another Mac, or the task's Mac
// is no longer set up. Every part is checked to a plain charset, so it needs
// no quoting.
func attachCommand(screen heyaapi.TaskTerminal, here string) (string, string) {
	attach := screen.Attach
	if attach == nil || attach.Bin == nil || !hcName.MatchString(screen.Terminal) || !hcName.MatchString(attach.Session) || !hcBin.MatchString(*attach.Bin) {
		return "", deferredText("taskTerminalNoAttach", nil)
	}
	if screen.Host == "" || !strings.EqualFold(screen.Host, here) {
		return "", deferredText("taskTerminalOtherMac", map[string]any{"host": screen.Host})
	}
	line := "HC_SESSION=" + attach.Session + " " + *attach.Bin + " attach " + screen.Terminal
	if screen.Machine == nil {
		return "exec env " + line, ""
	}
	if attach.SSH == nil || !sshAlias.MatchString(*attach.SSH) {
		return "", deferredText("taskTerminalMachineGone", map[string]any{"machine": *screen.Machine})
	}
	return "exec /usr/bin/ssh -t " + *attach.SSH + " '" + line + "'", ""
}

func localHost() string {
	name, _ := os.Hostname()
	return strings.TrimSuffix(name, ".local")
}

// hasGhostty is whether Ghostty is installed: Terminal cannot split side by
// side into a new shell.
func hasGhostty() bool {
	_, err := os.Stat("/Applications/Ghostty.app")
	return err == nil
}

// ghosttyWindow opens a Ghostty window running argv 2 in dir argv 1 (none when empty).
const ghosttyWindow = `on run argv
	tell application "Ghostty"
		set cfg to new surface configuration
		if item 1 of argv is not "" then set initial working directory of cfg to item 1 of argv
		set command of cfg to item 2 of argv
		new window with configuration cfg
		activate
	end tell
end run`

// shellQuote single-quotes s for zsh.
func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// attachScript is the.command file's text. With a dir it starts there and
// says so (OSC 7), which is where new splits and tabs open.
func attachScript(command, name, dir string) string {
	return terminalScript(command, name, dir, locales.TaskTerminalDetachHint())
}

// terminalScript is the.command file's text with hint printed under the
// window's title before command runs.
func terminalScript(command, name, dir, hint string) string {
	cd := ""
	if filepath.IsAbs(dir) {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			cd = "cd " + shellQuote(dir) + " && printf '\\e]7;file://%s%s\\a' \"$HOST\" " + shellQuote((&url.URL{Path: dir}).EscapedPath()) + "\n"
		}
	}
	// hc's own variables would tie this window to whatever terminal Heya was opened from.
	return "#!/bin/zsh\nrm -f \"$0\"\nunset HC_SCOPE HC_TERMINAL_ID HC_TERMINAL_SOCKET HC_SESSION\n" + cd + "printf '\\e]0;%s\\a' " + name + "\necho " + shellQuote(hint) + "\n" + command + "\n"
}

func openAgyTerminal(bin, dir string) error {
	const name = "heya"
	script := terminalScript("cd "+shellQuote(dir)+" && exec "+shellQuote(bin), name, dir, locales.OnboardingAgyLoginNote())
	return openTerminalScript(script, name, dir, false)
}

func openInTerminal(command, name, dir string) error {
	return openInTerminalScript(attachScript(command, name, dir), name, dir)
}

// openInTerminalScript writes script to a temporary.command file and opens
// it in Terminal, or in a Ghostty window starting in dir.
func openInTerminalScript(script, name, dir string) error {
	return openTerminalScript(script, name, dir, true)
}

func openTerminalScript(script, name, dir string, preferGhostty bool) error {
	if !hcName.MatchString(name) {
		return errors.New("invalid terminal name")
	}
	file, err := os.CreateTemp("", "heya-attach-"+name+"-*.command")
	if err != nil {
		return err
	}
	path := file.Name()
	if _, err := file.WriteString(script); err != nil {
		file.Close()
		os.Remove(path)
		return err
	}
	file.Close()
	if err := os.Chmod(path, 0o700); err != nil {
		os.Remove(path)
		return err
	}
	open := exec.Command("/usr/bin/open", "-a", "Terminal", filepath.Clean(path))
	if preferGhostty && hasGhostty() {
		if !filepath.IsAbs(dir) {
			dir = ""
		}
		open = exec.Command("/usr/bin/osascript", "-e", ghosttyWindow, dir, filepath.Clean(path))
	}
	if out, err := open.CombinedOutput(); err != nil {
		os.Remove(path)
		return fmt.Errorf("%v %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
