package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func doctorResponse(status int, text string) *http.Response {
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(text))}
}

// doctorFixture is the shape heya really answers with: the shared sample
// the TypeScript tests also assert, so the two sides cannot drift.
func doctorFixture(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "test", "fixtures", "heya-doctor-sample.json"))
	if errors.Is(err, os.ErrNotExist) && runtime.GOOS == "windows" {
		t.Skip("shared doctor fixture requires the source checkout")
	}
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// TestDoctorContract: POST /api/doctor answers at as an ISO time, version and
// the checks in order; answer only goes when 试答一句 asked for it.
func TestDoctorContract(t *testing.T) {
	fixture := string(doctorFixture(t))
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	var bodies []map[string]any
	client.SlowHTTP = &http.Client{Transport: personalTransport(func(r *http.Request) (*http.Response, error) {
		if r.Method != "POST" || r.URL.Path != "/api/doctor" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		raw := verifyRequest(t, r, &key.PublicKey)
		var body map[string]any
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Errorf("body: %v", err)
			}
		}
		bodies = append(bodies, body)
		return doctorResponse(200, fixture), nil
	})}
	got, err := client.Doctor(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	if got.At != "2023-11-14T22:13:20.000Z" || got.Version != "0.1.0" || got.AppVersion != "0.3.25" || len(got.Checks) != 10 {
		t.Fatalf("got %+v", got)
	}
	if got.Checks[0].ID != "daemon" || got.Checks[0].Status != "warn" || got.Checks[0].Data["launchAgent"] != "installed" {
		t.Fatalf("daemon %+v", got.Checks[0])
	}
	start := got.Checks[5]
	if start.ID != "agent-start" || start.Status != "fail" || start.Action != "terminal" {
		t.Fatalf("agent-start %+v", start)
	}
	if start.Data["exit_code"] != float64(2) || start.Data["reason"] != "process_exited" {
		t.Fatalf("agent-start data %+v", start.Data)
	}
	screen, _ := start.Data["screen"].([]any)
	if len(screen) != 5 || screen[0] != "<user>@<host> demo" {
		t.Fatalf("screen %+v", start.Data["screen"])
	}
	if _, err := client.Doctor(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	if len(bodies) != 2 || len(bodies[0]) != 0 {
		t.Fatalf("bodies %+v", bodies)
	}
	if answer, _ := bodies[1]["answer"].(bool); !answer || len(bodies[1]) != 1 {
		t.Fatalf("answer body %+v", bodies[1])
	}
}

// TestDoctorSlowHTTP: the checkup goes by SlowHTTP, not the 30-second one.
func TestDoctorSlowHTTP(t *testing.T) {
	fixture := string(doctorFixture(t))
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	client.HTTP = &http.Client{Transport: personalTransport(func(r *http.Request) (*http.Response, error) {
		t.Fatal("the checkup used the 30-second HTTP client")
		return nil, nil
	})}
	client.SlowHTTP = &http.Client{Transport: personalTransport(func(r *http.Request) (*http.Response, error) {
		verifyRequest(t, r, &key.PublicKey)
		return doctorResponse(200, fixture), nil
	})}
	if _, err := client.Doctor(context.Background(), false); err != nil {
		t.Fatal(err)
	}
}

// TestDoctorOldHeya: a heya before  answers 404, which the page says.
func TestDoctorOldHeya(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	client.SlowHTTP = &http.Client{Transport: personalTransport(func(r *http.Request) (*http.Response, error) {
		verifyRequest(t, r, &key.PublicKey)
		return doctorResponse(404, `{"error":"not-found"}`), nil
	})}
	_, err = client.Doctor(context.Background(), false)
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != http.StatusNotFound {
		t.Fatalf("%v", err)
	}
}

// TestDoctorWithoutVersion: a reply without the version is not the contract.
func TestDoctorWithoutVersion(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	client.SlowHTTP = &http.Client{Transport: personalTransport(func(r *http.Request) (*http.Response, error) {
		verifyRequest(t, r, &key.PublicKey)
		return doctorResponse(200, `{"at":"2023-11-14T22:13:20.000Z","checks":[]}`), nil
	})}
	_, err = client.Doctor(context.Background(), false)
	if !errors.Is(err, ErrBadResponse) {
		t.Fatalf("%v", err)
	}
}
