package heyaapi

import (
	"context"
	"io"
	"net/http"
	"testing"
)

func TestLocalAccountsContract(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	c, err := NewClient("http://127.0.0.1:8790", NewSigner(key))
	if err != nil {
		t.Fatal(err)
	}
	posted := false
	c.HTTP = &http.Client{Transport: sessionTransport{http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		if r.URL.Path != "/api/accounts" {
			t.Fatal(r.URL.Path)
		}
		if r.Method == http.MethodPost {
			if string(body) != `{"local":true,"kind":"chatgpt"}` {
				t.Fatal(string(body))
			}
			posted = true
			io.WriteString(w, `{"name":"chatgpt"}`)
			return
		}
		io.WriteString(w, `{"accounts":[{"name":"chatgpt","kind":"chatgpt","local":true}],"local":[{"kind":"chatgpt","cli":"Codex","found":true,"version":"0.166.0","signedIn":true,"tooOld":false,"added":true,"minVersion":"0.165.0"}]}`)
	})}}
	name, err := c.AddAccount(context.Background(), NewAccount{Kind: "chatgpt", Local: true})
	if err != nil || name != "chatgpt" || !posted {
		t.Fatal(name, err, posted)
	}
	list, err := c.Accounts(context.Background())
	if err != nil || len(list.Local) != 1 || len(list.Accounts) != 1 {
		t.Fatal(list, err)
	}
	cli := list.Local[0]
	if !list.Accounts[0].Local || cli.CLI != "Codex" || !cli.Found || cli.SignedIn == nil || !*cli.SignedIn || !cli.Added || cli.Version != "0.166.0" || cli.MinVersion != "0.165.0" || cli.TooOld {
		t.Fatal(list)
	}
}
