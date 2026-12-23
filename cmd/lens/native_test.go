package main

import (
	"runtime"
	"slices"
	"testing"

	"github.com/lxn/win"
)

func TestDismissButtons(t *testing.T) {
	for _, tt := range []struct {
		keys []uintptr
		want uint8
	}{
		{[]uintptr{win.VK_ESCAPE}, dismissKey},
		{[]uintptr{win.VK_MENU, win.VK_TAB}, dismissKey},
		{[]uintptr{win.VK_TAB}, 0},
		{[]uintptr{win.VK_MENU, 'E'}, 0},
		{[]uintptr{win.VK_SNAPSHOT}, 0},
		{[]uintptr{win.VK_MENU, win.VK_SNAPSHOT}, 0},
		{[]uintptr{win.VK_LWIN, win.VK_SHIFT, 'S'}, 0},
		{[]uintptr{win.VK_F12}, 0},
		{[]uintptr{win.VK_LBUTTON}, 2},
	} {
		got := buttonMask(func(k uintptr) bool { return slices.Contains(tt.keys, k) })
		if got != tt.want {
			t.Errorf("%v: got %d, want %d", tt.keys, got, tt.want)
		}
	}
}

func TestScanConflictKeepsItemHotkey(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	const mods = 7
	if ok, _, _ := register.Call(0, 9, mods, 'R'); ok == 0 {
		t.Skip("test shortcut unavailable")
	}
	defer unregister.Call(0, 9)
	var h hotkeys
	defer h.release()
	if h.configure("Ctrl+Alt+Shift+E", "Ctrl+Alt+Shift+R", "Ctrl+Alt+Shift+G", "Ctrl+Alt+Shift+I") == nil {
		t.Fatal("expected scan conflict")
	}
	if h.bind() == nil || h.bound != [4]bool{true, false, true, true} {
		t.Fatalf("unexpected registrations: %v", h.bound)
	}
}

func TestCraftHotkeyConflicts(t *testing.T) {
	var h hotkeys
	if h.configure("Alt+E", "Alt+R", "Alt+E", "Alt+I") == nil {
		t.Fatal("expected duplicate craft/item conflict")
	}
	if h.configure("Alt+E", "Alt+R", "Alt+R", "Alt+I") == nil {
		t.Fatal("expected duplicate craft/scan conflict")
	}
	if h.configure("Alt+E", "Alt+R", "Alt+C", "Alt+R") == nil {
		t.Fatal("expected duplicate inventory/scan conflict")
	}
	if _, err := parse("Alt+C"); err != nil {
		t.Fatalf("Alt+C should be valid: %v", err)
	}
}

func TestChords(t *testing.T) {
	for _, s := range []string{"E", "Ctrl+C", "Alt+Ctrl+C", "F12", "Alt+Alt+R", "Foo+A", "Ctrl+!!!"} {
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

func TestCopyKeys(t *testing.T) {
	for advanced, want := range map[bool][]uint16{true: {0x1d, 0x38, 0x2e}, false: {0x1d, 0x2e}} {
		keys := copyKeys(advanced)
		if len(keys) != len(want) {
			t.Fatal(keys)
		}
		for i, k := range keys {
			if k.Ki.WScan != want[i] || k.Ki.DwFlags != 8 {
				t.Fatal(k)
			}
		}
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
