package main

import "testing"

func TestChords(t *testing.T) {
	for _, s := range []string{"E", "Ctrl+C", "F12", "Alt+Alt+R", "Foo+A", "Ctrl+!!!"} {
		if _, e := parse(s); e == nil {
			t.Error(s)
		}
	}
	a, _ := parse("Ctrl+Alt+Q")
	b, _ := parse("alt+ctrl+q")
	if a != b || a.key != 'Q' || a.mods != 3 {
		t.Fatal(a, b)
	}
}
