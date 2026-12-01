package appstate

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"
)

func TestLogRequestKeepsOutQueries(t *testing.T) {
	var out bytes.Buffer
	log := slog.New(slog.NewTextHandler(&out, nil))
	logRequest(log, "GET", "/api/history?before=12&q=secret", 500, time.Second, nil)
	logRequest(log, "GET", "/api/me", 200, 10*time.Millisecond, nil)
	logRequest(log, "GET", "/api/me", 0, time.Second, context.Canceled)
	logRequest(log, "GET", "/api/me", 0, time.Second, errors.New("dial tcp: refused"))
	text := out.String()
	if strings.Contains(text, "secret") || !strings.Contains(text, "/api/history?…") || !strings.Contains(text, "refused") {
		t.Errorf("请求日志不对：%s", text)
	}
	if strings.Count(text, "\n") != 2 {
		t.Errorf("成功的快请求和取消的不该记：%s", text)
	}
}
