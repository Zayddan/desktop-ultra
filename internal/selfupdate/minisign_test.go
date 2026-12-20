package selfupdate

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"strings"
	"testing"

	"golang.org/x/crypto/blake2b"
)

// testKey makes a key pair the way minisign does, and its .pub content.
func testKey(t *testing.T, id byte) (ed25519.PrivateKey, string) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	raw := append([]byte("Ed"), id, 1, 2, 3, 4, 5, 6, 7)
	return priv, "untrusted comment: minisign public key\n" + base64.StdEncoding.EncodeToString(append(raw, pub...)) + "\n"
}

func testSign(priv ed25519.PrivateKey, id byte, msg []byte, trusted string) []byte {
	h := blake2b.Sum512(msg)
	sig := ed25519.Sign(priv, h[:])
	head := append([]byte("ED"), id, 1, 2, 3, 4, 5, 6, 7)
	global := ed25519.Sign(priv, append(append([]byte{}, sig...), trusted...))
	return []byte("untrusted comment: signature from minisign secret key\n" +
		base64.StdEncoding.EncodeToString(append(head, sig...)) + "\n" +
		"trusted comment: " + trusted + "\n" +
		base64.StdEncoding.EncodeToString(global) + "\n")
}

func TestCheckRelease(t *testing.T) {
	priv, pub := testKey(t, 0xA1)
	other, otherPub := testKey(t, 0xB2)
	keys := parseKeys(pub)
	sums := []byte("abc  desktop-ultra-linux-amd64.tar.gz\n")
	good := testSign(priv, 0xA1, sums, "desktop-ultra 1.2.0")

	if err := checkRelease(keys, "1.2.0", sums, good); err != nil {
		t.Fatalf("a good signature: %v", err)
	}
	for name, c := range map[string]struct {
		keys    []pubKey
		version string
		sums    []byte
		sig     []byte
		want    string
	}{
		"no key in this build":   {nil, "1.2.0", sums, good, "no release signing key"},
		"changed SHA256SUMS":     {keys, "1.2.0", []byte("evil  desktop-ultra-linux-amd64.tar.gz\n"), good, "bad signature"},
		"old release as new one": {keys, "1.3.0", sums, good, "not desktop-ultra 1.3.0"},
		"untrusted key":          {keys, "1.2.0", sums, testSign(other, 0xB2, sums, "desktop-ultra 1.2.0"), "doesn't trust"},
		"key id forged":          {keys, "1.2.0", sums, testSign(other, 0xA1, sums, "desktop-ultra 1.2.0"), "bad signature"},
		"comment changed":        {keys, "1.2.0", sums, []byte(strings.Replace(string(testSign(priv, 0xA1, sums, "desktop-ultra 1.1.0")), "1.1.0", "1.2.0", 1)), "trusted comment"},
		"garbage":                {keys, "1.2.0", sums, []byte("hello"), "malformed"},
	} {
		err := checkRelease(c.keys, c.version, c.sums, c.sig)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: err = %v, want %q", name, err, c.want)
		}
	}

	// a rotation: both keys listed
	both := parseKeys(pub + otherPub)
	if err := checkRelease(both, "1.2.0", sums, testSign(other, 0xB2, sums, "desktop-ultra 1.2.0")); err != nil {
		t.Fatalf("second key: %v", err)
	}
}

func TestShippedKeyFile(t *testing.T) {
	// parseKeys skips what it can't read: a key in another format (minisign 2
	// makes SLH-DSA keys unless given -E) would leave releases with no key
	for _, line := range strings.Split(releaseKeys, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "untrusted comment:") {
			continue
		}
		if len(parseKeys(line)) != 1 {
			t.Errorf("minisign.pub: %q isn't an Ed25519 minisign key: make it with minisign -G -E", line)
		}
	}
}
