package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"testing"
	"time"
)

func TestResearchCalls(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var calls, bodies, clients []string
	handler := func(client string) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body := verifyRequest(t, r, &key.PublicKey)
			calls = append(calls, r.Method+" "+r.URL.RequestURI())
			bodies = append(bodies, string(body))
			clients = append(clients, client)
			report := `"slug":"ecc","title":"ECC 是什么","question":"值不值得装？","status":"published","created":"2026-10-27","published":"2026-10-27","tweet":"","url":"https://example.test/@u/ecc"`
			switch r.Method + " " + r.URL.Path {
			case "GET /api/research":
				io.WriteString(w, `{"reports":[{`+report+`},{"slug":"draft","title":"草稿","question":"q","status":"draft","created":"2026-10-30","published":"","tweet":"","url":""}]}`)
			case "GET /api/research/ecc":
				io.WriteString(w, `{"report":{`+report+`,"body":"\n## 摘要\n"}}`)
			case "PUT /api/research/ecc":
				io.WriteString(w, `{"report":{`+report+`,"body":"新"},"changed":true,"deployed":true,"warning":"commit"}`)
			case "DELETE /api/research/ecc":
				io.WriteString(w, `{"ok":true,"deployed":true,"site":"cached","expires":"2026-11-07T02:59:00.000Z","warning":"commit"}`)
			case "POST /api/research/draft/publish":
				io.WriteString(w, `{"ok":true,"live":false,"warning":"commit"}`)
			case "POST /api/research/ecc/unpublish":
				io.WriteString(w, `{"ok":true,"deployed":true,"site":"still-up"}`)
			case "POST /api/research/ecc/publish":
				w.WriteHeader(http.StatusConflict)
				io.WriteString(w, `{"error":"state-changed"}`)
			case "POST /api/research/odd/unpublish":
				io.WriteString(w, `{"deployed":true}`)
			case "POST /api/research":
				io.WriteString(w, `{"id":21}`)
			case "GET /api/research/gone":
				w.WriteHeader(http.StatusNotFound)
				io.WriteString(w, `{"error":"not-found"}`)
			case "PUT /api/research/draft":
				w.WriteHeader(http.StatusBadGateway)
				io.WriteString(w, `{"error":"deploy-failed"}`)
			default:
				t.Errorf("path %s", r.URL.RequestURI())
			}
		})
	}
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	if c.SlowHTTP == nil || c.SlowHTTP.Timeout != 5*time.Minute || c.HTTP.Timeout != 30*time.Second {
		t.Fatal("a save that deploys needs minutes, the rest keep 30 s")
	}
	c.HTTP = &http.Client{Transport: sessionTransport{handler("fast")}}
	c.SlowHTTP = &http.Client{Transport: sessionTransport{handler("slow")}}
	ctx := context.Background()
	reports, err := c.ResearchReports(ctx)
	if err != nil || len(reports) != 2 || reports[0].URL != "https://example.test/@u/ecc" || reports[1].Status != "draft" || reports[0].Body != "" {
		t.Fatal(reports, err)
	}
	report, err := c.ResearchReport(ctx, "ecc")
	if err != nil || report.Body != "\n## 摘要\n" || report.Title != "ECC 是什么" {
		t.Fatal(report, err)
	}
	saved, err := c.SaveResearch(ctx, "ecc", "ECC 是什么", "值不值得装？", "新")
	if err != nil || !saved.Changed || !saved.Deployed || saved.Warning != "commit" || saved.Report.Body != "新" {
		t.Fatal(saved, err)
	}
	removed, err := c.DeleteResearch(ctx, "ecc")
	if err != nil || !reflect.DeepEqual(removed, ResearchTakedown{OK: true, Deployed: true, Site: "cached", Expires: "2026-11-07T02:59:00.000Z", Warning: "commit"}) {
		t.Fatal(removed, err)
	}
	published, err := c.PublishResearch(ctx, "draft")
	if err != nil || !reflect.DeepEqual(published, ResearchPublished{OK: true, Warning: "commit"}) {
		t.Fatal(published, err)
	}
	if removed, err := c.UnpublishResearch(ctx, "ecc"); err != nil || removed.Site != "still-up" || !removed.Deployed {
		t.Fatal(removed, err)
	}
	if _, err := c.PublishResearch(ctx, "ecc"); err == nil || err.(*Error).Code != "state-changed" {
		t.Fatal(err)
	}
	// An answer that does not say ok is not taken for one.
	if _, err := c.UnpublishResearch(ctx, "odd"); !errors.Is(err, ErrBadResponse) {
		t.Fatal(err)
	}
	id, err := c.StartResearch(ctx, "  Claude Code 插件生态？\n哪些值得装  ")
	if err != nil || id != 21 {
		t.Fatal(id, err)
	}
	if _, err := c.ResearchReport(ctx, "gone"); err == nil || err.(*Error).Code != "not-found" {
		t.Fatal(err)
	}
	if _, err := c.SaveResearch(ctx, "draft", "t", "q", "b"); err == nil || err.(*Error).Code != "deploy-failed" {
		t.Fatal(err)
	}
	wantCalls := []string{"GET /api/research", "GET /api/research/ecc", "PUT /api/research/ecc", "DELETE /api/research/ecc", "POST /api/research/draft/publish",
		"POST /api/research/ecc/unpublish", "POST /api/research/ecc/publish", "POST /api/research/odd/unpublish", "POST /api/research",
		"GET /api/research/gone", "PUT /api/research/draft"}
	if !reflect.DeepEqual(calls, wantCalls) {
		t.Fatal(calls)
	}
	// Writes that deploy wait on the slow client.
	if !reflect.DeepEqual(clients, []string{"fast", "fast", "slow", "slow", "slow", "slow", "slow", "slow", "fast", "fast", "slow"}) {
		t.Fatal(clients)
	}
	var put map[string]string
	if err := json.Unmarshal([]byte(bodies[2]), &put); err != nil || !reflect.DeepEqual(put, map[string]string{"title": "ECC 是什么", "question": "值不值得装？", "body": "新"}) {
		t.Fatal(bodies[2], err)
	}
	if bodies[8] != `{"question":"Claude Code 插件生态？\n哪些值得装"}` || bodies[3] != "" || bodies[4] != "" || bodies[5] != "" {
		t.Fatal(bodies)
	}
	// Nothing goes out for a slug the server would refuse, or an empty field.
	before := len(calls)
	for _, slug := range []string{"", "Upper", "../x", "a/b", "a b"} {
		if _, err := c.ResearchReport(ctx, slug); !errors.Is(err, ErrBadRequest) {
			t.Error(slug, err)
		}
		if _, err := c.DeleteResearch(ctx, slug); !errors.Is(err, ErrBadRequest) {
			t.Error(slug, err)
		}
		if _, err := c.PublishResearch(ctx, slug); !errors.Is(err, ErrBadRequest) {
			t.Error(slug, err)
		}
		if _, err := c.UnpublishResearch(ctx, slug); !errors.Is(err, ErrBadRequest) {
			t.Error(slug, err)
		}
	}
	if _, err := c.SaveResearch(ctx, "ecc", " ", "q", "b"); !errors.Is(err, ErrBadRequest) {
		t.Error(err)
	}
	if _, err := c.StartResearch(ctx, "  "); !errors.Is(err, ErrBadRequest) {
		t.Error(err)
	}
	if len(calls) != before {
		t.Fatal(calls[before:])
	}
}
