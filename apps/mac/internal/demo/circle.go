//go:build js && wasm

package demo

import "encoding/json"

// circle is English's companions (heya's /api/circle, not the plugin's):
// the visitor and three made-up people.
type circle struct {
	Me    circleMe     `json:"me"`
	Peers []circlePeer `json:"peers"`
	Prefs struct {
		NotifyStarts bool `json:"notifyStarts"`
		OnlineToast  int  `json:"onlineToast"`
	} `json:"prefs"`
}

type circleMe struct {
	Key    string `json:"key"`
	Name   string `json:"name"`
	Named  bool   `json:"named"`
	Hidden bool   `json:"hidden"`
}

type circlePeer struct {
	Key    string `json:"key"`
	Name   string `json:"name"`
	Online bool   `json:"online"`
	Active bool   `json:"active"`
	Away   bool   `json:"away"`
	Today  int    `json:"today"`
	Streak int    `json:"streak"`
	Seen   int64  `json:"seen"`
}

func newCircle() *circle {
	c := &circle{Me: circleMe{Key: "me", Hidden: false}, Peers: demoPeers()}
	c.Prefs.NotifyStarts, c.Prefs.OnlineToast = true, 5
	return c
}

// circleRoute answers GET /api/circle and POST /api/circle/{profile,prefs}.
func (s *Server) circleRoute(q req) (int, any, bool) {
	c := s.w.circle
	switch {
	case q.Method == "GET" && q.Path == "/api/circle":
		return 200, c, false
	case q.Method == "POST" && q.Path == "/api/circle/profile":
		var b map[string]json.RawMessage
		if !q.decode(&b) {
			return 400, map[string]string{"error": "invalid"}, false
		}
		if v, ok := b["name"]; ok && json.Unmarshal(v, &c.Me.Name) == nil {
			c.Me.Named = c.Me.Name != ""
		}
		if v, ok := b["hidden"]; ok {
			_ = json.Unmarshal(v, &c.Me.Hidden)
		}
		return 200, c, false
	case q.Method == "POST" && q.Path == "/api/circle/prefs":
		var b map[string]json.RawMessage
		if !q.decode(&b) {
			return 400, map[string]string{"error": "invalid"}, false
		}
		if v, ok := b["notifyStarts"]; ok {
			_ = json.Unmarshal(v, &c.Prefs.NotifyStarts)
		}
		if v, ok := b["onlineToast"]; ok {
			_ = json.Unmarshal(v, &c.Prefs.OnlineToast)
		}
		return 200, c, false
	}
	return 404, nil, false
}
