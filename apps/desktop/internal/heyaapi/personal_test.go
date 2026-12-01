package heyaapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

type personalTransport func(*http.Request) (*http.Response, error)

func (f personalTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestPersonalSettingsSignedContract(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	signer := NewSigner(key)
	signer.DeviceID = "test-device"
	client, err := NewClient("http://127.0.0.1:8790", signer)
	if err != nil {
		t.Fatal(err)
	}
	name, habits, calls := "朋友", "- 写短", 0
	client.HTTP = &http.Client{Transport: personalTransport(func(r *http.Request) (*http.Response, error) {
		if r.Body == nil {
			r.Body = http.NoBody
		}
		raw := verifyRequest(t, r, &key.PublicKey)
		calls++
		field, value := "callName", name
		if r.URL.Path == "/api/settings/habits" {
			field, value = "text", habits
		} else if r.URL.Path != "/api/settings/call-name" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		if r.Method == "PUT" {
			var body map[string]string
			if err := json.Unmarshal(raw, &body); err != nil || (field == "text" && (len(body) != 2 || body["base"] != "base-hash")) || (field == "callName" && len(body) != 1) {
				t.Fatalf("invalid body: %v", err)
			}
			value = body[field]
			if field == "text" {
				habits = value
			} else {
				name = value
			}
		} else if r.Method != "GET" {
			t.Fatalf("unexpected method: %s", r.Method)
		}
		data, _ := json.Marshal(map[string]any{field: value, "base": "base-hash", "callNameManaged": true})
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(string(data))), Request: r}, nil
	})}
	ctx := context.Background()
	got, err := client.PersonalSettings(ctx)
	if err != nil || got.CallName != name || got.Text != habits || got.Base != "base-hash" || !got.CallNameManaged {
		t.Fatal(got, err)
	}
	if _, err := client.SavePersonalSetting(ctx, false, "", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := client.SavePersonalSetting(ctx, true, "- 先列步骤", got.Base); err != nil {
		t.Fatal(err)
	}
	got, err = client.PersonalSettings(ctx)
	if err != nil || got.CallName != "" || got.Text != "- 先列步骤" || calls != 6 {
		t.Fatal(got, err, calls)
	}
}

func TestPersonalPartialLoadAndResetContract(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	signer := NewSigner(key)
	signer.DeviceID = "test-device"
	client, err := NewClient("http://127.0.0.1:8790", signer)
	if err != nil {
		t.Fatal(err)
	}
	client.HTTP = &http.Client{Transport: personalTransport(func(r *http.Request) (*http.Response, error) {
		if r.Body == nil {
			r.Body = http.NoBody
		}
		raw := verifyRequest(t, r, &key.PublicKey)
		code, data := 200, `{"callName":"朋友","callNameManaged":false}`
		if r.URL.Path == "/api/settings/habits" {
			code, data = 400, `{"error":"habits-invalid"}`
			if r.Method == "PUT" {
				var body map[string]any
				if err := json.Unmarshal(raw, &body); err != nil || body["reset"] != true || body["text"] != "" || len(body) != 2 {
					t.Fatalf("bad reset: %s", raw)
				}
				code, data = 200, `{"text":"","base":"reset-base"}`
			}
		}
		return &http.Response{StatusCode: code, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(data)), Request: r}, nil
	})}
	value, err := client.PersonalSettings(context.Background())
	if err != nil || value.CallName != "朋友" || value.NameError != "" || value.HabitsError != "habits-invalid" {
		t.Fatal(value, err)
	}
	value, err = client.ResetPersonalHabits(context.Background())
	if err != nil || value.Base != "reset-base" {
		t.Fatal(value, err)
	}
}
