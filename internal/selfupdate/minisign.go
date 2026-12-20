package selfupdate

import (
	"bytes"
	"crypto/ed25519"
	_ "embed"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/crypto/blake2b"
)

// Releases are signed with minisign (https://jedisct1.github.io/minisign/):
// SHA256SUMS.minisig signs SHA256SUMS, which lists every file of the release.
// The signing key never goes near GitHub, so a compromised GitHub account
// can't push an update to servers. Several keys may be listed, for a
// rotation; lines starting with "untrusted comment:" are ignored.
//
//go:embed minisign.pub
var releaseKeys string

type pubKey struct {
	id  [8]byte
	key ed25519.PublicKey
}

func parseKeys(s string) []pubKey {
	var keys []pubKey
	for _, line := range strings.Split(s, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "untrusted comment:") || strings.HasPrefix(line, "#") {
			continue
		}
		b, err := base64.StdEncoding.DecodeString(line)
		if err != nil || len(b) != 42 || string(b[:2]) != "Ed" {
			continue
		}
		var k pubKey
		copy(k.id[:], b[2:10])
		k.key = ed25519.PublicKey(b[10:])
		keys = append(keys, k)
	}
	return keys
}

var errNoKey = errors.New("this build has no release signing key, so it can't check updates: install a release build")

// verifySignature checks a minisign signature of msg and returns its
// trusted comment (signed too).
func verifySignature(keys []pubKey, msg, sigFile []byte) (string, error) {
	if len(keys) == 0 {
		return "", errNoKey
	}
	lines := strings.Split(strings.ReplaceAll(string(sigFile), "\r\n", "\n"), "\n")
	if len(lines) < 4 || !strings.HasPrefix(lines[2], "trusted comment: ") {
		return "", errors.New("malformed signature")
	}
	sig, err1 := base64.StdEncoding.DecodeString(strings.TrimSpace(lines[1]))
	global, err2 := base64.StdEncoding.DecodeString(strings.TrimSpace(lines[3]))
	if err1 != nil || err2 != nil || len(sig) != 74 || len(global) != ed25519.SignatureSize {
		return "", errors.New("malformed signature")
	}
	var signed []byte
	switch string(sig[:2]) {
	case "ED": // the default since minisign 0.11: the file is hashed first
		h := blake2b.Sum512(msg)
		signed = h[:]
	case "Ed":
		signed = msg
	default:
		return "", errors.New("unknown signature algorithm")
	}
	var key ed25519.PublicKey
	for _, k := range keys {
		if bytes.Equal(k.id[:], sig[2:10]) {
			key = k.key
		}
	}
	if key == nil {
		return "", errors.New("signed with a key this build doesn't trust")
	}
	if !ed25519.Verify(key, signed, sig[10:]) {
		return "", errors.New("bad signature")
	}
	trusted := strings.TrimPrefix(lines[2], "trusted comment: ")
	if !ed25519.Verify(key, append(append([]byte{}, sig[10:]...), trusted...), global) {
		return "", errors.New("bad signature on the trusted comment")
	}
	return trusted, nil
}

// checkRelease: SHA256SUMS is signed by a trusted key, for this version (the
// trusted comment names it, so an old signed release can't pass for a new one).
func checkRelease(keys []pubKey, version string, sums, sig []byte) error {
	trusted, err := verifySignature(keys, sums, sig)
	if err != nil {
		return fmt.Errorf("SHA256SUMS: %w: not installed", err)
	}
	if trusted != "desktop-ultra "+version {
		return fmt.Errorf("the signature is for %q, not desktop-ultra %s: not installed", trusted, version)
	}
	return nil
}
