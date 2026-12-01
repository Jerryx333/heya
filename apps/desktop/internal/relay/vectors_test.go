package relay

import (
	"crypto/ecdh"
	"encoding/hex"
	"testing"
)

// heya-relay docs/testvectors.json.
func TestVectors(t *testing.T) {
	key := func(seed byte) *ecdh.PrivateKey {
		b := make([]byte, 32)
		for i := range b {
			b[i] = seed + byte(i)
		}
		k, _ := ecdh.X25519().NewPrivateKey(b)
		return k
	}
	host, e := key(0x10), key(0x40)
	hs := startClientWith(host.PublicKey().Bytes(), e)
	h := func(s string) []byte { b, _ := hex.DecodeString(s); return b }
	if hex.EncodeToString(hs.Hello) != "0179a631eede1bf9c98f12032cdeadd0e7a079398fc786b88cc846ec89af85a51a" {
		t.Fatal("client hello")
	}
	if HostID(host.PublicKey().Bytes()) != "GutExPD1wgwE4-X9a6juTQ" {
		t.Fatal("host id")
	}
	s, err := hs.Finish(h("0223b7bb8c91ae008711fb12846780bcdf1e065f821bdfec49f57e7c7dcd4c482382bbb60efa05aba908e58faaa99a2eaabefb34e8e38cb8f9d70e8a6b3a06a99b"))
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(s.Seal(h("10000000017b226d6574686f64223a22474554222c2270617468223a222f6170692f6d65222c2268656164657273223a5b5d7d"))); got != "034dfc07f112cb157ef46e09844005a1083a57d23a1cdd2114d4688bc0e4eedbba0090993b37d50c52bd6f1a60e8c311fac2a0e3098956f5f20515c5e2ca3885104345cb" {
		t.Fatal("c2h")
	}
	plain, err := s.Open(h("037cb58cea53aa142e0d1a71bcd1dd28eb9af29e7ede339f9b612fad3f1c3a44549f9081e005e9409e526a2d570d19be87b12a10e870d50a464686b4b385a28d0be547a634c2cafe3311aafacb70c9c5e61183c8"))
	if err != nil || hex.EncodeToString(plain) != "20000000017b22737461747573223a3230302c2268656164657273223a5b5b22436f6e74656e742d54797065222c226170706c69636174696f6e2f6a736f6e225d5d7d" {
		t.Fatal("h2c")
	}
}
