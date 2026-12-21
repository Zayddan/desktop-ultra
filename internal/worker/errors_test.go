package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWriteErrCodes(t *testing.T) {
	for _, c := range []struct {
		err    error
		status int
		code   string
		path   string
	}{
		{&fs.PathError{Op: "open", Path: "/home/ada/x", Err: fs.ErrNotExist}, http.StatusNotFound, "not_found", "/home/ada/x"},
		{&fs.PathError{Op: "open", Path: "/root", Err: fs.ErrPermission}, http.StatusForbidden, "permission_denied", "/root"},
		{fmt.Errorf("saving: %w", errAdminRequired), http.StatusForbidden, "admin_required", ""},
		{badRequest("invalid JSON body"), http.StatusBadRequest, "", ""},
		{badCode("trash_refused", "refusing to trash /etc", "path", "/etc"), http.StatusBadRequest, "trash_refused", "/etc"},
	} {
		rec := httptest.NewRecorder()
		writeErr(rec, c.err)
		var body struct {
			Error string            `json:"error"`
			Code  string            `json:"code"`
			Args  map[string]string `json:"args"`
		}
		json.Unmarshal(rec.Body.Bytes(), &body)
		if rec.Code != c.status || body.Code != c.code || body.Args["path"] != c.path || body.Error == "" {
			t.Errorf("%v: got %d %+v", c.err, rec.Code, body)
		}
	}
	if !errors.Is(fmt.Errorf("x: %w", errAdminRequired), errAdminRequired) {
		t.Error("errAdminRequired isn't found by errors.Is")
	}
}
