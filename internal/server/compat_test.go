package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// Written by 0.1.0. A field read under another name would sign nobody in.
const passkeys010 = `{
  "users": {
    "1000": {
      "name": "ada",
      "handle": "MDEyMzQ1Njc4OWFiY2RlZg==",
      "keys": [
        {
          "id": "Y3JlZGVudGlhbC0x",
          "name": "Laptop",
          "rpId": "du.example.com",
          "created": "2026-01-02T03:04:05Z",
          "credential": {
            "id": "Y3JlZGVudGlhbC0x",
            "publicKey": "cHVibGljLWtleQ==",
            "attestationType": "none",
            "attestationFormat": "none",
            "transport": [
              "internal",
              "hybrid"
            ],
            "flags": {
              "userPresent": true,
              "userVerified": true,
              "backupEligible": true,
              "backupState": true
            },
            "authenticator": {
              "AAGUID": "AAAAAAAAAAAAAAAAAAAAAA==",
              "signCount": 7,
              "attachment": "platform"
            },
            "attestation": {}
          }
        }
      ]
    }
  }
}`

func TestOldPasskeys(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, passkeyFileName)
	os.WriteFile(path, []byte(passkeys010), 0o600)
	p := newPasskeyStore(dir)
	if p.broken != nil {
		t.Fatal(p.broken)
	}
	u := p.users["1000"]
	if u == nil || len(u.Keys) != 1 {
		t.Fatalf("%+v", p.users)
	}
	c := u.Keys[0].Cred
	if string(u.Handle) != "0123456789abcdef" || string(c.ID) != "credential-1" || string(c.PublicKey) != "public-key" || c.Authenticator.SignCount != 7 || !c.Flags.BackupEligible {
		t.Errorf("%+v %+v", u, c)
	}

	// saved again, nothing is missing
	if err := p.save(); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var before, after any
	json.Unmarshal([]byte(passkeys010), &before)
	json.Unmarshal(b, &after)
	if !reflect.DeepEqual(before, after) {
		t.Errorf("now:\n%s", b)
	}
}
