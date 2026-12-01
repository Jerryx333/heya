package appstate

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"
)

// logRequest notes a request that failed or took long: its method and path
// (IDs at most), status and time, never its body or headers.
func logRequest(log *slog.Logger, method, path string, status int, took time.Duration, err error) {
	if path, _, cut := strings.Cut(path, "?"); cut {
		method += " " + path + "?…"
	} else {
		method += " " + path
	}
	switch {
	case errors.Is(err, context.Canceled):
	case err != nil:
		log.Warn("request failed", "request", method, "took", took.Round(time.Millisecond), "err", err)
	case status >= 400:
		log.Warn("request failed", "request", method, "status", status, "took", took.Round(time.Millisecond))
	case took >= 3*time.Second:
		log.Info("request slow", "request", method, "status", status, "took", took.Round(time.Millisecond))
	}
}
