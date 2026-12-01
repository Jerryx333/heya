package english

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"time"

	"heya/apps/desktop/internal/features"
)

const buildPath = "/api/packs/build"
const buildInterval = 3 * time.Second

type BuildJob struct {
	ID     string `json:"id"`
	PackID string `json:"packId"`
	Title  string `json:"title"`
	Kind   string `json:"kind"`
	State  string `json:"state"`
	Done   int    `json:"done"`
	Total  int    `json:"total"`
	Error  string `json:"error"`
}

func buildError(code string) string {
	switch code {
	case "one-input":
		return t().BuildOneInput
	case "ai-unavailable":
		return t().BuildUnavailable
	case "ai-bad-output":
		return t().BuildBadOutput
	case "too-long":
		return t().BuildTooLong
	case "invalid":
		return t().BuildInvalid
	default:
		return t().BuildDisconnected
	}
}
func buildCallCode(err error) string {
	// Match protocol codes, never translated descriptions or raw errors.
	for _, code := range []string{"ai-unavailable", "ai-bad-output", "too-long", "invalid"} {
		if features.Code(err) == code {
			return code
		}
	}
	return "connection"
}
func (j BuildJob) Progress() string {
	switch j.State {
	case "queued":
		return t().BuildQueued
	case "splitting":
		return t().BuildSplitting
	case "filling":
		return t().BuildFilling(j.Done, j.Total)
	case "done":
		return t().BuildDone(j.Title)
	case "failed":
		return buildError(j.Error)
	default:
		return t().BuildPreparing
	}
}

type buildRequest struct {
	RequestID string `json:"requestID"`
	Kind      string `json:"kind"`
	Value     string `json:"value"`
	Count     int    `json:"count,omitempty"`
}
type BuildState struct {
	BuildSupported               bool
	BuildJobs                    []BuildJob
	BuildText, BuildScene        string
	BuildCount                   int
	BuildSaving                  bool
	BuildFailure, BuildPollError string
	buildPending                 *buildRequest
	buildRetryID                 string
	buildSeen                    map[string]bool
	buildRefreshPacks            bool
	buildStop                    context.CancelFunc
	buildContext                 context.Context
	buildEpoch                   int
	buildFetching                bool
}

func (m *Model) SubmitBuild() {
	if m.BuildSaving {
		return
	}
	m.buildRetryID = ""
	text, scene := strings.TrimSpace(m.BuildText), strings.TrimSpace(m.BuildScene)
	if text != "" && scene != "" {
		m.BuildFailure = "one-input"
		return
	}
	value, kind, count := scene, "scene", m.BuildCount
	if text != "" {
		value, kind, count = text, "text", 0
	}
	if value == "" || (kind == "scene" && (count < 8 || count > 12)) {
		m.BuildFailure = "invalid"
		return
	}
	if len([]rune(value)) > 4000 {
		m.BuildFailure = "too-long"
		return
	}
	r := m.buildPending
	if r == nil || r.Kind != kind || r.Value != value || r.Count != count {
		r = &buildRequest{RequestID: completionID(), Kind: kind, Value: value, Count: count}
		m.buildPending = r
	}
	body, _ := json.Marshal(r)
	m.sendBuild(buildPath, body, "")
}
func (m *Model) RetryBuild(id string) {
	if m.BuildSaving {
		return
	}
	m.sendBuild(buildPath+"/"+url.PathEscape(id)+"/retry", []byte(`{}`), id)
}
func (m *Model) sendBuild(path string, body []byte, retryID string) {
	m.BuildSaving, m.BuildFailure, m.buildRetryID = true, "", retryID
	pending := m.buildPending
	m.fc.Run(func() {
		_, err := m.fc.Post(m.bg, path, body)
		m.fc.Update(func() {
			m.BuildSaving = false
			if err != nil {
				m.BuildFailure = buildCallCode(err)
				return
			}
			if retryID == "" {
				m.buildPending = nil
				if pending != nil {
					if pending.Kind == "text" && strings.TrimSpace(m.BuildText) == pending.Value {
						m.BuildText = ""
					}
					if pending.Kind == "scene" && strings.TrimSpace(m.BuildScene) == pending.Value {
						m.BuildScene = ""
					}
				}
			}
			if m.visible {
				m.RefreshBuilds()
			}
		})
	})
}
func (m *Model) RefreshBuilds() {
	if m.buildFetching {
		return
	}
	m.buildFetching = true
	epoch := m.buildEpoch
	ctx := m.buildContext
	if ctx == nil {
		ctx = m.bg
	}
	m.fc.Run(func() {
		data, err := m.fc.Get(ctx, buildPath)
		var answer struct {
			Jobs []BuildJob `json:"jobs"`
		}
		if err == nil {
			err = json.Unmarshal(data, &answer)
		}
		m.fc.Update(func() {
			if epoch != m.buildEpoch {
				return
			}
			m.buildsIn = true
			m.buildFetching = false
			if features.Status(err) == 404 {
				m.BuildSupported, m.BuildJobs, m.BuildPollError = false, nil, ""
				m.stopBuilds()
				return
			}
			if err != nil {
				m.BuildPollError = "progress"
				return
			}
			m.BuildSupported, m.BuildPollError, m.BuildJobs = true, "", answer.Jobs
			if m.buildSeen == nil {
				m.buildSeen = map[string]bool{}
			}
			for _, job := range answer.Jobs {
				if job.State == "done" && !m.buildSeen[job.ID] {
					m.buildRefreshPacks = true
					m.buildSeen[job.ID] = true
				}
			}
			if m.buildRefreshPacks {
				m.refreshBuildPacks(ctx, epoch)
			}
		})
	})
}
func (m *Model) refreshBuildPacks(ctx context.Context, epoch int) {
	m.fc.Run(func() {
		data, err := m.fc.Get(ctx, "/api/packs")
		var answer Catalog
		if err == nil {
			err = json.Unmarshal(data, &answer)
		}
		m.fc.Update(func() {
			if epoch != m.buildEpoch {
				return
			}
			if err != nil {
				m.BuildPollError = "packs"
				return
			}
			m.applyCatalog(answer, false)
			m.buildRefreshPacks = false
		})
	})
}
func (m *Model) startBuilds() {
	m.stopBuilds()
	ctx, cancel := context.WithCancel(m.bg)
	m.buildContext, m.buildStop = ctx, cancel
	m.RefreshBuilds()
	go func() {
		ticker := time.NewTicker(buildInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.fc.Update(func() {
					if ctx.Err() == nil {
						m.RefreshBuilds()
					}
				})
			}
		}
	}()
}
func (m *Model) stopBuilds() {
	m.buildEpoch++
	m.buildFetching = false
	if m.buildStop != nil {
		m.buildStop()
		m.buildStop = nil
	}
}
