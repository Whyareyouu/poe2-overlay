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

func TestClipboardOwner(t *testing.T) {
	if !allowedOwner(0, 42, false) || !allowedOwner(42, 42, true) || allowedOwner(12, 42, true) || allowedOwner(0, 42, true) {
		t.Fatal("clipboard ownership")
	}
}
func TestItemText(t *testing.T) {
	const item = "Item Class: Wands\r\nRarity: Rare\r\nExample\r\n--------\r\nItem Level: 80"
	if got, e := itemText("\ufeff\r\n" + item + "\r\n"); e != nil || got != item {
		t.Fatal(got, e)
	}
	for _, s := range []string{"", "note", "Item Class: Wands", "Rarity: Rare"} {
		if _, e := itemText(s); e == nil {
			t.Error(s)
		}
	}
}
