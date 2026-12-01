package main

import (
	"errors"
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"heya/apps/desktop/locales"
)

// assistantNameMaxRunes is the most Unicode characters a name may hold.
const assistantNameMaxRunes = 40

// assistantName is the name signed on the assistant's own messages: "Heya" by
// default, the last the owner set in Settings, kept across restarts. It is a
// package variable so the bylines (rendered from package
// functions) read it without an *App.
var assistantName = "Heya"

// assistantNameText returns the name to show, "Heya" when none was set.
func assistantNameText() string {
	if strings.TrimSpace(assistantName) == "" {
		return "Heya"
	}
	return assistantName
}

// defaultAssistantNameFile is ~/.config/heya/assistant-name, next to the theme
// and language (language.go, ui_settings_theme.go).
func defaultAssistantNameFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "assistant-name")
}

// loadAssistantName reads the name saved last; a missing or unreadable file
// keeps "Heya". The input starts at the saved name.
func (a *App) loadAssistantName() {
	a.readAssistantName(false)
}

func (a *App) readAssistantName(preserveDraft bool) {
	previous, draft := assistantNameText(), a.assistantNameDraft
	defer func() {
		if preserveDraft && draft != previous {
			a.assistantNameDraft = draft
		}
	}()
	assistantName = "Heya"
	if a.assistantNameFile == "" {
		a.assistantNameDraft = assistantNameText()
		return
	}
	data, err := os.ReadFile(a.assistantNameFile)
	if err != nil {
		a.assistantNameDraft = assistantNameText()
		return
	}
	// Writers add a terminal newline; validate the actual stored name.
	if name, err := validAssistantName(strings.TrimSuffix(string(data), "\n")); err == nil {
		assistantName = name
	}
	a.assistantNameDraft = assistantNameText()
}

// validAssistantName checks a name the owner typed. It returns the name to keep
// (trimmed, "Heya" when blank) and an error when it cannot be saved. A name is
// one line of at most assistantNameMaxRunes Unicode characters with no control
// characters; blank resets to "Heya".
func validAssistantName(raw string) (string, error) {
	if !utf8.ValidString(raw) {
		return "", errAssistantNameControl
	}
	for _, r := range raw {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || r == '\u2028' || r == '\u2029' {
			return "", errAssistantNameControl
		}
	}
	name := strings.TrimSpace(raw)
	if name == "" {
		return "Heya", nil
	}
	if strings.ContainsAny(name, "\n\r") {
		return "", errAssistantNameLine
	}
	if len([]rune(name)) > assistantNameMaxRunes {
		return "", errAssistantNameLength
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", errAssistantNameControl
		}
	}
	return name, nil
}

// setAssistantName keeps name (already validated) and applies it at once; a
// failed write only means the next start shows "Heya" and the name shown now
// does not change. Blank resets to the default: no file to keep.
func (a *App) setAssistantName(name string) error {
	if a.assistantNameFile == "" {
		return errors.New("assistant name storage unavailable")
	}
	if name == "Heya" {
		if err := os.Remove(a.assistantNameFile); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	if a.assistantNameFile != "" && name != "Heya" {
		if err := os.MkdirAll(filepath.Dir(a.assistantNameFile), 0o700); err != nil {
			return err
		}
		tmp := a.assistantNameFile + ".tmp"
		if err := os.WriteFile(tmp, []byte(name+"\n"), 0o600); err != nil {
			return err
		}
		if err := os.Rename(tmp, a.assistantNameFile); err != nil {
			_ = os.Remove(tmp)
			return err
		}
	}
	// Applied only after a successful write (or when there is no file, or a
	// reset that removes the file): a failed save never changes what shows.
	assistantName = name
	a.invalidateWindows() // signatures in every window refresh now
	return nil
}

// saveAssistantName validates the input and keeps it; it shows the first
// problem found and never claims success it did not earn.
func (a *App) saveAssistantName() {
	name, err := validAssistantName(a.assistantNameDraft)
	if err != nil {
		switch {
		case errors.Is(err, errAssistantNameLength):
			a.assistantNameError = locales.AssistantNameErrorLength()
		case errors.Is(err, errAssistantNameControl):
			a.assistantNameError = locales.AssistantNameErrorControl()
		default:
			a.assistantNameError = locales.AssistantNameErrorLine()
		}
		a.assistantNameSaved = ""
		return
	}
	if werr := a.setAssistantName(name); werr != nil {
		a.assistantNameError = locales.AssistantNameErrorWrite()
		a.assistantNameSaved = ""
		return
	}
	a.assistantNameDraft = name
	a.assistantNameError = ""
	a.assistantNameSaved = locales.AssistantNameSaved()
}

var (
	errAssistantNameLine    = errors.New("line")
	errAssistantNameLength  = errors.New("length")
	errAssistantNameControl = errors.New("control")
)
