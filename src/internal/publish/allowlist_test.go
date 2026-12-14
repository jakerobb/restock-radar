package publish

import (
	"slices"
	"strings"
	"testing"
)

func TestExportKeepsListedFieldsInOrder(t *testing.T) {
	shape := Object{
		"b": Number, "a": String, "when": Time, "ok": Bool,
		"items":  listOf(Object{"keep": String}),
		"counts": dictOf(Number),
		"nested": Object{"x": Number},
	}
	doc := `{"b":9007199254740993,"secret":{"deep":["x"]},"a":"<&> \u2028","when":"2026-12-14T12:00:00.5Z","ok":true,` +
		`"items":[{"keep":"k","drop":1},{"keep":null}],"counts":{"us":1,"eu":2},"nested":null}` + "\n"
	out, dropped, err := export([]byte(doc), shape)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"b":9007199254740993,"a":"\u003c\u0026\u003e \u2028","when":"2026-12-14T12:00:00.5Z","ok":true,` +
		`"items":[{"keep":"k"},{"keep":null}],"counts":{"us":1,"eu":2},"nested":null}` + "\n"
	if string(out) != want {
		t.Errorf("export:\n got %s\nwant %s", out, want)
	}
	if want := []string{"items[].drop", "secret"}; !slices.Equal(dropped, want) {
		t.Errorf("dropped %q, want %q", dropped, want)
	}
}

func TestExportIsTyped(t *testing.T) {
	for _, tc := range []struct {
		name, doc string
		shape     Shape
		err       string
	}{
		{"object for a string", `{"a":{"email":"x@example.com"}}`, Object{"a": String}, "a: expected string, found an object"},
		{"array for an object", `{"a":[1]}`, Object{"a": Object{"b": Number}}, "a: expected"},
		{"string for a number", `{"a":"1"}`, Object{"a": Number}, "a: expected number, found a string"},
		{"not a time", `{"a":"yesterday"}`, Object{"a": Time}, "a: expected a time"},
		{"wrong element", `{"a":[1,"x"]}`, Object{"a": listOf(Number)}, "a[]: expected number, found a string"},
		{"wrong dict value", `{"a":{"k":true}}`, Object{"a": dictOf(Number)}, "a{}: expected number, found a boolean"},
		{"trailing data", `{} {}`, Object{}, "unexpected data"},
		{"truncated", `{"a":`, Object{"a": String}, "a:"},
	} {
		if _, _, err := export([]byte(tc.doc), tc.shape); err == nil || !strings.Contains(err.Error(), tc.err) {
			t.Errorf("%s: error %v, want %q", tc.name, err, tc.err)
		}
	}
}

func TestFingerprintFollowsTheSpecsShape(t *testing.T) {
	before := describeShape(specsDoc)
	specsDoc["extra"] = String
	defer delete(specsDoc, "extra")
	if describeShape(specsDoc) == before {
		t.Error("adding a field doesn't change the description the fingerprint is made from")
	}
	if describeShape(Object{"a": String, "b": Number}) != describeShape(Object{"b": Number, "a": String}) {
		t.Error("description depends on map order")
	}
}
