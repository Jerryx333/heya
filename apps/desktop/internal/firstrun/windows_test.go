package firstrun

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestParseWindowsSetupStatus(t *testing.T) {
	status, err := ParseWindowsStatus([]byte("diagnostic\r\n" + `{"schema":1,"ok":true,"phase":"account-ready","marker":"[heya-setup:123]"}`))
	if err != nil || status.Phase != "account-ready" || status.Marker != "[heya-setup:123]" {
		t.Fatalf("%+v, %v", status, err)
	}
	for _, raw := range []string{`{"ok":true,"phase":"unknown"}`, `{"ok":false,"phase":"account-ready"}`, `{"ok":true`} {
		if _, err := ParseWindowsStatus([]byte(raw)); err == nil {
			t.Fatalf("accepted %q", raw)
		}
	}
}

func TestWaitWindowsRoundChecksUntilPersistedReply(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	calls := 0
	status, checked := WaitWindowsRound(ctx, time.Millisecond, func(context.Context) (WindowsStatus, error) {
		calls++
		switch calls {
		case 1:
			return WindowsStatus{}, errors.New("background restarting")
		case 2:
			return WindowsStatus{Phase: "account-ready"}, nil
		default:
			return WindowsStatus{Phase: "first-round-complete"}, nil
		}
	})
	if !checked || calls != 3 || status.Phase != "first-round-complete" {
		t.Fatalf("calls=%d checked=%v status=%+v", calls, checked, status)
	}
}

func TestWaitWindowsRoundStopsOnCancellationAndReportsEvidence(t *testing.T) {
	for _, readable := range []bool{false, true} {
		ctx, cancel := context.WithCancel(context.Background())
		calls := 0
		status, checked := WaitWindowsRound(ctx, time.Hour, func(context.Context) (WindowsStatus, error) {
			calls++
			cancel()
			if readable {
				return WindowsStatus{Phase: "account-ready"}, nil
			}
			return WindowsStatus{}, errors.New("background unavailable")
		})
		if calls != 1 || checked != readable || status.Phase != "" {
			t.Fatalf("readable=%v calls=%d checked=%v status=%+v", readable, calls, checked, status)
		}
	}
}

func TestWaitWindowsRoundWaitsAFreshIntervalAfterSlowStatus(t *testing.T) {
	const interval = 25 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	var finished time.Time
	calls := 0
	status, checked := WaitWindowsRound(ctx, interval, func(context.Context) (WindowsStatus, error) {
		calls++
		if calls == 1 {
			time.Sleep(2 * interval)
			finished = time.Now()
			return WindowsStatus{Phase: "account-ready"}, nil
		}
		if elapsed := time.Since(finished); elapsed < interval {
			t.Fatalf("next check started %s after the slow check ended, want at least %s", elapsed, interval)
		}
		return WindowsStatus{Phase: "first-round-complete"}, nil
	})
	if calls != 2 || !checked || status.Phase != "first-round-complete" {
		t.Fatalf("calls=%d checked=%v status=%+v", calls, checked, status)
	}
}

func TestWaitWindowsRoundReturnsOnModelFailure(t *testing.T) {
	calls := 0
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	status, checked := WaitWindowsRound(ctx, time.Hour, func(context.Context) (WindowsStatus, error) {
		calls++
		return WindowsStatus{Phase: "account-ready", Failure: "rate-limit"}, nil
	})
	if calls != 1 || !checked || status.Failure != "rate-limit" {
		t.Fatalf("模型失败没有结束轮询：%d, %t, %+v", calls, checked, status)
	}
}

func TestWindowsRoundResendKeepsUnconfirmedClientID(t *testing.T) {
	for _, tc := range []struct {
		name, id, failure, want string
	}{
		{"status timed out", "original", "", "check"},
		{"status unavailable", "original", "", "check"},
		{"unrecognized status", "original", "pending", "check"},
		{"transport failure", "original", "transport", "retry"},
		{"explicit model failure", "original", "unsupported-model", "send"},
		{"first attempt", "", "", "send"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := WindowsRoundAction(tc.id, tc.failure); got != tc.want {
				t.Fatalf("action = %q, want %q", got, tc.want)
			}
		})
	}
}
