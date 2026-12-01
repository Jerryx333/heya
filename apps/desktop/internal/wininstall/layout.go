package wininstall

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"heya/apps/desktop/locales"
)

const TrialAttempts = 3

type Activation struct {
	Active        string         `json:"active"`
	Previous      jsontext.Value `json:"previous"`
	Pending       jsontext.Value `json:"pending"`
	Failed        []string       `json:"failed,omitempty"`
	Testing       bool           `json:"testing,omitempty"`
	TrialSnapshot bool           `json:"trialSnapshot,omitempty"`
	RetryCount    int            `json:"retryCount,omitempty"`
	RetryAfter    int64          `json:"retryAfter,omitempty"`
	Generation    *uint64        `json:"generation"`
}

var versionID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
var DeviceName = regexp.MustCompile(`(?i)^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)`)

func ValidVersion(id string) bool {
	return versionID.MatchString(id) && !strings.HasSuffix(id, ".") && !DeviceName.MatchString(id)
}

func ParseActivation(data []byte) (Activation, error) {
	var a Activation
	if err := json.Unmarshal(data, &a, json.RejectUnknownMembers(true)); err != nil {
		return a, fmt.Errorf("%s: %w", locales.HeyaHostActivationInvalid(), err)
	}
	if !ValidVersion(a.Active) || a.Generation == nil || *a.Generation > 1<<53-1 {
		return a, errors.New(locales.HeyaHostActivationFieldsInvalid())
	}
	for _, field := range []struct {
		name string
		raw  jsontext.Value
	}{{"previous", a.Previous}, {"pending", a.Pending}} {
		if bytes.Equal(field.raw, []byte("null")) {
			continue
		}
		var id string
		if json.Unmarshal(field.raw, &id) != nil || !ValidVersion(id) {
			return a, errors.New(locales.HeyaHostActivationFieldInvalid(field.name))
		}
	}
	if len(a.Failed) > 64 {
		return a, errors.New(locales.HeyaHostActivationFieldsInvalid())
	}
	for _, id := range a.Failed {
		if !ValidVersion(id) {
			return a, errors.New(locales.HeyaHostActivationFieldsInvalid())
		}
	}
	if (a.TrialSnapshot && !a.Testing) || (a.Testing || a.RetryAfter != 0) && string(a.Pending) == "null" ||
		a.RetryCount < 0 || a.RetryCount >= TrialAttempts || a.RetryAfter < 0 || a.RetryCount != 0 && a.RetryAfter == 0 {
		return a, errors.New(locales.HeyaHostActivationFieldsInvalid())
	}
	return a, nil
}

type Installation struct {
	Activation
	Directory string `json:"directory"`
	Node      string `json:"node"`
	Bootstrap string `json:"bootstrap"`
	Desktop   string `json:"desktop"`
	HeyaHome   string `json:"heyaHome"`
}

func ReadSmallFile(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	const limit = 16 * 1024
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if len(data) > limit {
		return nil, errors.New(locales.HeyaHostFileTooLarge(path))
	}
	return data, err
}

func Locate(root string, check func(string, bool) error) (Installation, error) {
	var found Installation
	if !filepath.IsAbs(root) {
		return found, errors.New(locales.HeyaHostRootMustBeAbsolute())
	}
	active := filepath.Join(root, "active.json")
	versions := filepath.Join(root, "versions")
	for _, dir := range []string{root, versions} {
		if err := check(dir, true); err != nil {
			return found, err
		}
	}
	if err := check(active, false); err != nil {
		return found, err
	}
	data, err := ReadSmallFile(active)
	if err != nil {
		return found, err
	}
	found.Activation, err = ParseActivation(data)
	if err != nil {
		return found, err
	}
	return LocateVersion(root, found.Activation, found.Active, check)
}

func LocateVersion(root string, state Activation, id string, check func(string, bool) error) (Installation, error) {
	found := Installation{Activation: state}
	found.Directory = filepath.Join(root, "versions", id)
	engine := filepath.Join(found.Directory, "engine")
	heya := filepath.Join(engine, "heya")
	bin := filepath.Join(heya, "bin")
	found.Node = filepath.Join(engine, "node.exe")
	found.Bootstrap = filepath.Join(bin, "heya-bootstrap.mjs")
	found.Desktop = filepath.Join(found.Directory, "Heya.exe")
	found.HeyaHome = filepath.Join(root, "heya")

	for _, dir := range []string{found.Directory, engine, heya, bin} {
		if err := check(dir, true); err != nil {
			return found, err
		}
	}
	for _, file := range []string{filepath.Join(found.Directory, "release.json"), found.Node, found.Bootstrap} {
		if err := check(file, false); err != nil {
			return found, err
		}
	}
	return found, nil
}
