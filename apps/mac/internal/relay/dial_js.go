//go:build js

package relay

import (
	"net/http"

	"github.com/coder/websocket"
)

// A browser's WebSocket takes no HTTP client.
func dialOptions(*http.Client) *websocket.DialOptions { return &websocket.DialOptions{} }
