package main

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/egoist/mygo/i18n"
	"heya/apps/desktop/locales"
	"strings"

	"heya/apps/desktop/internal/cloud"
)

// Device codes (, as Ikaga's `ikaga signin
// approve`): this Mac signs in by a code another signed-in Heya approves,
// and, signed in, approves a code a new iPhone, Mac or `heya app cloud
// login` shows. Before approving it says which device asks.

// startCodeSignIn shows a code here and waits until another Heya approves
// it (or the code expires, or 取消).
func (a *App) startCodeSignIn() {
	cs := a.cloud
	if cs == nil || cs.busy || cs.session != nil {
		return
	}
	ctx, cancel := context.WithCancel(a.context())
	cs.dcodeCancel, cs.err = cancel, ""
	client := cs.client
	a.signIn(func(_ context.Context, d cloud.NewDevice) (cloud.Login, error) {
		dc, err := client.StartDeviceCode(ctx, d)
		if err != nil {
			return cloud.Login{}, err
		}
		a.uiUpdate(func() {
			if cs.dcodeCancel != nil {
				cs.dcode = &dc
			}
		})
		a.stateChanged()
		return client.DeviceCodeLogin(ctx, dc)
	}, "device-code")
}

// endCodeWait stops waiting for a code to be approved.
func (a *App) endCodeWait() {
	cs := a.cloud
	if cs.dcodeCancel != nil {
		cs.dcodeCancel()
	}
	cs.dcode, cs.dcodeCancel = nil, nil
}

// showApproveCode finds the device that shows the code typed in.
func (a *App) showApproveCode() {
	cs := a.cloud
	code := strings.ToUpper(strings.TrimSpace(cs.approveCode))
	if cs.session == nil || cs.approving || code == "" {
		return
	}
	signer, err := cs.session.Signer()
	if err != nil {
		cs.approveErr = keepM1Text("cloudApproveKeyFailed", map[string]any{"error": err.Error()})
		return
	}
	cs.approving, cs.approveErr, cs.approveNote, cs.asking = true, "", "", nil
	ctx, client := a.context(), cs.client
	a.run(func() {
		asking, err := client.ShowDeviceCode(ctx, signer, code)
		a.uiUpdate(func() {
			cs.approving = false
			if err != nil {
				cs.approveErr = describeApprove(err)
				return
			}
			cs.asking = &asking
		})
		a.stateChanged()
	})
}

// answerApprove lets the device found in, or not.
func (a *App) answerApprove(yes bool) {
	cs := a.cloud
	if cs.asking == nil || cs.session == nil || cs.approving {
		return
	}
	asking, code := *cs.asking, strings.ToUpper(strings.TrimSpace(cs.approveCode))
	if !yes {
		cs.asking, cs.approveCode, cs.approveNote = nil, "", keepM1Text("cloudApproveDenied", map[string]any{"name": asking.Name})
		return
	}
	signer, err := cs.session.Signer()
	if err != nil {
		cs.approveErr = keepM1Text("cloudApproveKeyFailed", map[string]any{"error": err.Error()})
		return
	}
	cs.approving, cs.approveErr = true, ""
	ctx, client := a.context(), cs.client
	a.run(func() {
		err := client.ApproveDeviceCode(ctx, signer, asking, code)
		a.uiUpdate(func() {
			cs.approving = false
			if err != nil {
				cs.approveErr = describeApprove(err)
				return
			}
			if cs.approved == nil {
				cs.approved = map[string]bool{}
			}
			cs.approved[asking.Device] = true
			cs.asking, cs.approveCode = nil, ""
			cs.approveNote = keepM1Text("cloudApproveApproved", map[string]any{"name": asking.Name})
			a.refreshCloud()
		})
		a.stateChanged()
	})
}

// askingKind is how the approval names the device.
func askingKind(a cloud.Asking) string {
	switch {
	case a.Kind == "host":
		return locales.CloudApproveHost()
	case a.Platform == "ios":
		return "iPhone"
	case a.Platform == "android":
		return locales.CloudAndroid()
	case a.Platform == "windows":
		return "Windows"
	case a.Platform == "mac":
		return locales.CloudApproveMac()
	}
	return "Heya"
}

func describeApprove(err error) string {
	switch cloud.Code(err) {
	case "flow-gone", "not-found":
		return keepM1Text("cloudApproveExpired", nil)
	case "forbidden":
		return keepM1Text("cloudApproveForbidden", nil)
	}
	if errors.Is(err, cloud.ErrUnreachable) {
		return keepM1Text("cloudApproveUnreachable", nil)
	}
	return cloud.Describe(err)
}

// keepM1Text keeps what to say, never the sentence in the language at the time.
// Plain text from servers and errors passes through unchanged.
func keepM1Text(key string, args map[string]any) string {
	data, _ := json.Marshal(struct {
		Key  string
		Args map[string]any
	}{key, args})
	return "\x00m1:" + string(data)
}

func sayM1Text(text string) string {
	data, ok := strings.CutPrefix(text, "\x00m1:")
	if !ok {
		return text
	}
	var notice struct {
		Key  string
		Args map[string]any
	}
	if json.Unmarshal([]byte(data), &notice) != nil {
		return text
	}
	for key, value := range notice.Args {
		if nested, ok := value.(string); ok {
			notice.Args[key] = sayM1Text(nested)
		}
	}
	return locales.Catalog.Format(i18n.Locale(), notice.Key, notice.Args)
}
