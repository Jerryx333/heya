package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"heya/apps/desktop/internal/flavor"
)

// modelPrefs are the model picker's 最近用过 and 收藏 ( 第 2 批), kept on
// this Mac in ~/.config/heya/model-picks.json (heya-preview for the preview).
// A model is known by prefID, its maker and its name case aside (in the
// settings also its tool/account), so a star stays on the model whichever of
// the maker's accounts runs it. A nil *modelPrefs keeps
// nothing and the picker shows no such line.
type modelPrefs struct {
	mu     sync.Mutex
	file   string // "" keeps them for this run only
	loaded bool
	data   modelPrefsData
}

type modelPrefsData struct {
	Recent    []string `json:"recent,omitempty"`
	Favorites []string `json:"favorites,omitempty"`
}

const modelPrefsRecentMax = 8

func defaultModelPrefsFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "model-picks.json")
}

func (m *modelPrefs) load() {
	if m.loaded {
		return
	}
	m.loaded = true
	if m.file == "" {
		return
	}
	if data, err := os.ReadFile(m.file); err == nil {
		_ = json.Unmarshal(data, &m.data)
	}
}

func (m *modelPrefs) save() {
	if m.file == "" {
		return
	}
	data, err := json.Marshal(m.data)
	if err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(m.file), 0o700); err != nil {
		return
	}
	tmp := m.file + ".tmp"
	if os.WriteFile(tmp, data, 0o600) == nil {
		_ = os.Rename(tmp, m.file)
	}
}

// used puts a model first among the recent ones.
func (m *modelPrefs) used(key string) {
	if m == nil || key == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.load()
	if len(m.data.Recent) > 0 && m.data.Recent[0] == key {
		return
	}
	m.data.Recent = slices.DeleteFunc(m.data.Recent, func(k string) bool { return k == key })
	m.data.Recent = append([]string{key}, m.data.Recent...)
	if len(m.data.Recent) > modelPrefsRecentMax {
		m.data.Recent = m.data.Recent[:modelPrefsRecentMax]
	}
	m.save()
}

func (m *modelPrefs) recent() []string {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.load()
	return slices.Clone(m.data.Recent)
}

func (m *modelPrefs) starred() []string {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.load()
	return slices.Clone(m.data.Favorites)
}

func (m *modelPrefs) isStarred(key string) bool {
	return slices.Contains(m.starred(), key)
}

// star stars a model, or takes its star off.
func (m *modelPrefs) star(key string, on bool) {
	if m == nil || key == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.load()
	m.data.Favorites = slices.DeleteFunc(m.data.Favorites, func(k string) bool { return k == key })
	if on {
		m.data.Favorites = append(m.data.Favorites, key)
	}
	m.save()
}
