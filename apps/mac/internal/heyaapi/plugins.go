package heyaapi

import (
	"context"
	"net/http"
	"net/url"
)

// Plugins reads GET /api/plugins (docs/app-api.md「功能模块」): the
// names of the feature services heya on this Mac passes requests on to,
// never where they listen.
func (c *Client) Plugins(ctx context.Context) ([]string, error) {
	var result struct {
		Plugins []struct {
			Name string `json:"name"`
		} `json:"plugins"`
	}
	_, data, err := c.perform(ctx, http.MethodGet, "/api/plugins", nil, performOptions{})
	if err == nil {
		err = decode(data, &result)
	}
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(result.Plugins))
	for _, plugin := range result.Plugins {
		names = append(names, plugin.Name)
	}
	return names, nil
}

// Plugin sends a signed GET or POST to /api/plugins/<name><path>, which heya
// passes on to that feature's service as it is; body is JSON for a POST and
// nil for a GET. The answer comes back as the service gave it.
func (c *Client) Plugin(ctx context.Context, method, name, path string, body []byte) ([]byte, error) {
	target := "/api/plugins/" + name + path
	// The companion list goes to heya itself whatever else its query carries
	// (v=2, away=1, idle=N since: an exact match sent those to the plugin).
	if (method == http.MethodGet && circleList(path, name)) || (method == http.MethodPost && (path == "/api/circle/profile" || path == "/api/circle/prefs" || path == "/api/circle/throw" || path == "/api/circle/earn" || path == "/api/circle/seen")) {
		target = path
	}
	// A feature's service may answer 201/202/204 (English's course builds answer 202).
	options := performOptions{okStatus: map[int]bool{http.StatusCreated: true, http.StatusAccepted: true, http.StatusNoContent: true}}
	if method == http.MethodPost {
		options.contentType = "application/json"
	}
	_, data, err := c.perform(ctx, method, target, body, options)
	return data, err
}

// circleList is GET /api/circle with app=<name> as its one app.
func circleList(path, name string) bool {
	u, err := url.Parse(path)
	return err == nil && u.Path == "/api/circle" && len(u.Query()["app"]) == 1 && u.Query().Get("app") == name
}
