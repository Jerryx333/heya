package english

import (
	"encoding/json"
	"heya/apps/desktop/internal/features"
)

// StoreCourse follows the store contract; installed is a version, not a boolean.
type StoreCourse struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Version     int    `json:"version"`
	Lessons     int    `json:"lessons"`
	Sentences   int    `json:"sentences"`
	Size        int64  `json:"size"`
	Installed   int    `json:"installed"`
	Update      bool   `json:"update"`
}

func (c StoreCourse) action() string {
	if c.Installed == 0 {
		return "install"
	}
	if c.Update {
		return "update"
	}
	return "remove"
}
func (c StoreCourse) label() string {
	switch c.action() {
	case "install":
		return t().StoreDownload
	case "update":
		return t().StoreUpdate
	default:
		return t().StoreRemove
	}
}

type StoreState struct {
	Courses      []StoreCourse
	Loading      bool
	Unavailable  bool
	Busy         string
	FailedID     string
	FailedAction string
	NeedsCatalog bool
}

func (m *Model) LoadStore() {
	if m.Store.Loading || m.Store.Busy != "" {
		return
	}
	m.Store.Loading = true
	m.fc.Run(func() {
		data, err := m.fc.Get(m.bg, "/api/store")
		var answer struct {
			Courses []StoreCourse `json:"courses"`
			Error   string        `json:"error"`
		}
		if err == nil {
			err = json.Unmarshal(data, &answer)
		}
		m.fc.Update(func() {
			m.Store.Loading = false
			m.Store.Unavailable = err != nil || answer.Error != ""
			if err == nil {
				m.Store.Courses = answer.Courses
			}
		})
	})
}

// StoreChange waits for the synchronous contract's ok response. A refresh
// failure retries only the catalog, never repeats an already completed deletion.
func (m *Model) StoreChange(id, action string) {
	if m.Store.Busy != "" || m.Store.Loading {
		return
	}
	m.Store.Busy, m.Store.FailedID, m.Store.FailedAction = id, "", ""
	refreshOnly := m.Store.NeedsCatalog
	m.fc.Run(func() {
		var err error
		if !refreshOnly {
			path := "/api/store/install"
			if action == "remove" {
				path = "/api/store/remove"
			}
			body, _ := json.Marshal(map[string]string{"id": id})
			var data []byte
			data, err = m.fc.Post(m.bg, path, body)
			var answer struct {
				OK bool `json:"ok"`
			}
			if err == nil {
				err = json.Unmarshal(data, &answer)
			}
			if err == nil && !answer.OK {
				err = features.ErrBadAnswer
			}
		}
		changed := err == nil
		var catalog Catalog
		if changed {
			var data []byte
			data, err = m.fc.Get(m.bg, "/api/packs")
			if err == nil {
				err = json.Unmarshal(data, &catalog)
			}
		}
		m.fc.Update(func() {
			m.Store.Busy = ""
			m.Store.NeedsCatalog = changed && err != nil
			if err != nil {
				m.Store.FailedID, m.Store.FailedAction = id, action
				m.LoadStore()
				return
			}
			// Removing the selected course chooses the first remaining course,
			// regardless of the backend's previous current pointer.
			selected := m.Settings.Source
			m.applyCatalog(catalog, false)
			if m.Settings.Source != selected && len(m.Courses) > 0 && len(m.Courses[0].Lessons) > 0 {
				m.Settings.Source = m.Courses[0].Lessons[0].Pack
			}
			if m.Settings.Source != selected {
				m.SetSettings(m.Settings)
			}
			m.LoadStore()
		})
	})
}
