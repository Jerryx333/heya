package heyaapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAttachmentUploadDownloadAndMessage(t *testing.T) {
	const clientID = attachmentTestClientID
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	image := []byte{0xff, 0xd8, 0xff, 0xe0, 0, 1}
	const id = "0123456789abcdef0123456789abcdef"
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		paths = append(paths, r.Method+" "+r.URL.Path)
		switch r.Method + " " + r.URL.Path {
		case "POST /api/attachments":
			if r.Header.Get("Content-Type") != "image/jpeg" || !bytes.Equal(body, image) {
				t.Error("upload must send the original signed JPEG bytes")
			}
			w.WriteHeader(201)
			fmt.Fprintf(w, `{"id":%q,"mime":"image/jpeg","size":%d}`, id, len(image))
		case "POST /api/messages":
			var message struct {
				ClientID    string   `json:"clientId"`
				Text        string   `json:"text"`
				Attachments []string `json:"attachments"`
			}
			if err := json.Unmarshal(body, &message); err != nil {
				t.Error(err)
			}
			if message.ClientID != clientID || message.Text != "" || len(message.Attachments) != 1 || message.Attachments[0] != id {
				t.Error("image-only message lost its identity or attachment")
			}
			fmt.Fprintf(w, `{"requestId":"app:%s"}`, clientID)
		case "GET /api/attachments/" + id:
			if r.Header.Get("Accept") != "image/*" {
				t.Error("missing image Accept")
			}
			w.Header().Set("Content-Type", "image/jpeg")
			w.Write(image)
		default:
			t.Error("unexpected request")
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	client := newSignedClient(t, server, NewSigner(key))
	if _, err := client.SendImages(context.Background(), clientID, "", [][]byte{image}); err != nil {
		t.Fatal(err)
	}
	got, err := client.DownloadAttachment(context.Background(), id)
	if err != nil || !bytes.Equal(got, image) {
		t.Fatalf("download: %v", err)
	}
	if len(paths) != 3 {
		t.Fatalf("requests: %v", paths)
	}
}

const attachmentTestClientID = "12345678-1234-4234-8234-123456789abc"

func TestAttachmentConflictReuploadsOnce(t *testing.T) {
	for _, alwaysConflict := range []bool{false, true} {
		t.Run(fmt.Sprint(alwaysConflict), func(t *testing.T) {
			key, err := GenerateKey()
			if err != nil {
				t.Fatal(err)
			}
			uploads, messages := 0, 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body := verifyRequest(t, r, &key.PublicKey)
				if r.URL.Path == "/api/attachments" {
					uploads++
					w.WriteHeader(201)
					fmt.Fprintf(w, `{"id":"%032x","mime":"image/jpeg","size":%d}`, uploads, len(body))
					return
				}
				messages++
				var message struct {
					ClientID    string   `json:"clientId"`
					Attachments []string `json:"attachments"`
				}
				if err := json.Unmarshal(body, &message); err != nil {
					t.Error(err)
				}
				if message.ClientID != attachmentTestClientID || len(message.Attachments) != 2 {
					t.Error("retry must preserve clientId and all images")
				} else if message.Attachments[0] != fmt.Sprintf("%032x", uploads-1) || message.Attachments[1] != fmt.Sprintf("%032x", uploads) {
					t.Error("retry must reference newly uploaded images in order")
				}
				if messages == 1 || alwaysConflict {
					w.WriteHeader(409)
					io.WriteString(w, `{"error":"attachment"}`)
					return
				}
				fmt.Fprintf(w, `{"requestId":"app:%s"}`, attachmentTestClientID)
			}))
			defer server.Close()
			client := newSignedClient(t, server, NewSigner(key))
			_, err = client.SendImages(context.Background(), attachmentTestClientID, "", [][]byte{{1}, {2}})
			if alwaysConflict {
				var failure *Error
				if !errors.As(err, &failure) || failure.Status != 409 || failure.Code != "attachment" {
					t.Fatalf("conflict: %v", err)
				}
			} else if err != nil {
				t.Fatal(err)
			}
			if uploads != 4 || messages != 2 {
				t.Fatalf("uploads=%d messages=%d", uploads, messages)
			}
		})
	}
}

func TestAttachmentHTTPErrors(t *testing.T) {
	for _, status := range []int{413, 415, 429} {
		for _, failMessage := range []bool{false, true} {
			t.Run(fmt.Sprintf("%d/message=%v", status, failMessage), func(t *testing.T) {
				key, err := GenerateKey()
				if err != nil {
					t.Fatal(err)
				}
				calls := 0
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					calls++
					body := verifyRequest(t, r, &key.PublicKey)
					if failMessage && r.URL.Path == "/api/attachments" {
						w.WriteHeader(201)
						fmt.Fprintf(w, `{"id":"%032x","mime":"image/jpeg","size":%d}`, 1, len(body))
						return
					}
					w.Header().Set("Retry-After", "5")
					w.WriteHeader(status)
					io.WriteString(w, `{"error":"attachment-limit","secret":"fake-attachment-secret"}`)
				}))
				defer server.Close()
				client := newSignedClient(t, server, NewSigner(key))
				_, err = client.SendImages(context.Background(), attachmentTestClientID, "保留文字", [][]byte{{1}})
				var failure *Error
				if !errors.As(err, &failure) || failure.Status != status {
					t.Fatalf("error: %v", err)
				}
				if bytes.Contains([]byte(fmt.Sprintf("%v %#v", err, err)), []byte("fake-attachment-secret")) {
					t.Fatal("response secret leaked")
				}
				want := 1
				if failMessage {
					want = 2
				}
				if calls != want {
					t.Fatalf("requests=%d want %d", calls, want)
				}
			})
		}
	}
}
