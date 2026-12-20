package worker

import (
	"encoding/json"
	"testing"
)

func TestPassiveOp(t *testing.T) {
	for _, c := range []struct {
		op, args string
		want     bool
	}{
		{"journal", `{}`, true},
		{"ports", `{}`, true},
		{"docker", `{"Method":"GET","Path":"/containers/json"}`, true},
		{"docker", `{"Method":"POST","Path":"/containers/x/stop"}`, false},
		{"unit-action", `{"Unit":"nginx.service","Action":"restart"}`, false},
		{"packages-job-status", `{"Since":0}`, false}, // following a job keeps access open
		{"user-create", `{"Name":"bob"}`, false},
	} {
		if got := passiveOp(c.op, json.RawMessage(c.args)); got != c.want {
			t.Errorf("passiveOp(%s, %s) = %v, want %v", c.op, c.args, got, c.want)
		}
	}
}
