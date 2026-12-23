package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unsafe"

	"github.com/kbinani/screenshot"
	"github.com/lxn/win"
	"golang.org/x/sys/windows"
)

var (
	user       = windows.NewLazySystemDLL("user32.dll")
	register   = user.NewProc("RegisterHotKey")
	unregister = user.NewProc("UnregisterHotKey")
	state      = user.NewProc("GetAsyncKeyState")
	sequence   = user.NewProc("GetClipboardSequenceNumber")
	owner      = user.NewProc("GetClipboardOwner")
	dpi        = user.NewProc("SetProcessDpiAwarenessContext")
	globalSize = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalSize")
)

type chord struct{ mods, key uintptr }

func parse(s string) (chord, error) {
	var k chord
	bad := fmt.Errorf("некорректная комбинация %q", s)
	parts := strings.Split(strings.ToUpper(s), "+")
	for _, m := range parts[:len(parts)-1] {
		v := map[string]uintptr{"ALT": 1, "CTRL": 2, "SHIFT": 4}[m]
		if v == 0 || k.mods&v != 0 {
			return k, bad
		}
		k.mods |= v
	}
	key := parts[len(parts)-1]
	if len(key) == 1 && ((key[0] >= 'A' && key[0] <= 'Z') || (key[0] >= '0' && key[0] <= '9')) && k.mods != 0 {
		k.key = uintptr(key[0])
	} else if strings.HasPrefix(key, "F") {
		n, e := strconv.Atoi(key[1:])
		if e != nil || n < 1 || n > 11 {
			return k, bad
		}
		k.key = uintptr(111 + n)
	} else {
		return k, bad
	}
	if k.key == 'C' && (k.mods == 2 || k.mods == 3) {
		return k, bad
	}
	return k, nil
}

type hotkeys struct {
	advancedCopy bool
	visible      bool
	craftVisible bool
	gameActive   bool
	copying      atomic.Bool
	buttons      uint8
	keys         [4]chord
	bound        [4]bool
	last         win.HWND
	scanSerial   int
	generation   atomic.Uint64
	craftGen     atomic.Uint64
}

func (h *hotkeys) release() {
	for i := range h.keys {
		if h.bound[i] {
			unregister.Call(0, uintptr(i+1))
			h.bound[i] = false
		}
	}
}
func (h *hotkeys) bind() error {
	var conflicts []error
	names := [4]string{"проверки предмета", "сканирования наград", "обновления крафта", "проверки стеша и инвентаря"}
	for i, k := range h.keys {
		if k.key == 0 {
			continue
		}
		ok, _, _ := register.Call(0, uintptr(i+1), k.mods|0x4000, k.key)
		h.bound[i] = ok != 0
		if ok == 0 {
			conflicts = append(conflicts, fmt.Errorf("Не удалось зарегистрировать сочетание для %s. Измените его в настройках.", names[i]))
		}
	}
	return errors.Join(conflicts...)
}
func (h *hotkeys) configure(a, b, c, d string) error {
	x, e := parse(a)
	if e != nil {
		return e
	}
	y, e := parse(b)
	if e != nil {
		return e
	}
	z, e := parse(c)
	if e != nil {
		return e
	}
	w, e := parse(d)
	if e != nil {
		return e
	}
	if x == y || x == z || x == w || y == z || y == w || z == w {
		return errors.New("комбинации совпадают")
	}
	prev := h.keys
	h.release()
	h.keys = [4]chord{x, y, z, w}
	err := h.bind()
	h.release()
	if err != nil && prev[0].key != 0 {
		h.keys = prev
	}
	h.generation.Add(1)
	h.last = 0
	return err
}
func pid(w win.HWND) uint32 { var p uint32; win.GetWindowThreadProcessId(w, &p); return p }
func processName(w win.HWND) string {
	if w == 0 {
		return ""
	}
	handle, e := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid(w))
	if e != nil {
		return ""
	}
	defer windows.CloseHandle(handle)
	var buf [1024]uint16
	n := uint32(len(buf))
	if windows.QueryFullProcessImageName(handle, 0, &buf[0], &n) != nil {
		return ""
	}
	return strings.ToLower(filepath.Base(windows.UTF16ToString(buf[:n])))
}
func game(w win.HWND) bool {
	switch processName(w) {
	case "pathofexile.exe", "pathofexile_x64.exe", "pathofexilesteam.exe", "pathofexile_x64steam.exe", "pathofexileegs.exe", "pathofexile_x64egs.exe", "pathofexile2.exe", "pathofexile2steam.exe":
		var title [128]uint16
		user.NewProc("GetWindowTextW").Call(uintptr(w), uintptr(unsafe.Pointer(&title[0])), 128)
		return strings.Contains(strings.ToLower(windows.UTF16ToString(title[:])), "path of exile 2")
	}
	return false
}
func down(key uintptr) bool { v, _, _ := state.Call(key); return v&0x8000 != 0 }

type bounds struct{ X, Y, Width, Height, MouseX, MouseY int }

func geometry(w win.HWND) (bounds, bool) {
	var r win.RECT
	var p, mouse win.POINT
	if !win.GetClientRect(w, &r) || !win.ClientToScreen(w, &p) || !win.GetCursorPos(&mouse) || r.Right < 100 || r.Bottom < 100 {
		return bounds{}, false
	}
	return bounds{int(p.X), int(p.Y), int(r.Right), int(r.Bottom), int(mouse.X), int(mouse.Y)}, true
}

const (
	dismissKey   uint8 = 1 << iota
	mouseButtons       = 2 | 4 | 8 | 16 | 32
)

func buttonMask(held func(uintptr) bool) (mask uint8) {
	if held(win.VK_ESCAPE) || (held(win.VK_MENU) && held(win.VK_TAB)) {
		mask |= dismissKey
	}
	for i, key := range [...]uintptr{win.VK_LBUTTON, win.VK_RBUTTON, win.VK_MBUTTON, win.VK_XBUTTON1, win.VK_XBUTTON2} {
		if held(key) {
			mask |= 2 << i
		}
	}
	return
}

func pressedButtons() uint8 { return buttonMask(down) }

func (h *hotkeys) checkDismiss() {
	if !h.visible {
		return
	}
	now := pressedButtons()
	pressed := now &^ h.buttons
	h.buttons = now
	if pressed&dismissKey != 0 {
		h.generation.Add(1)
		emit("hide", 0, nil, nil)
	} else if pressed&mouseButtons != 0 {
		// Dragging a screenshot selection can start outside the card.
		switch processName(win.GetForegroundWindow()) {
		case "screenclippinghost.exe", "snippingtool.exe", "screensketch.exe":
			return
		}
		var p win.POINT
		if win.GetCursorPos(&p) {
			emit("click", 0, map[string]any{"bounds": bounds{MouseX: int(p.X), MouseY: int(p.Y)}}, nil)
		}
	}
}

func (h *hotkeys) captureScan(b bounds, scanID int, mode string) {
	w := win.GetForegroundWindow()
	ticket := h.generation.Load()
	img, err := screenshot.CaptureRect(image.Rect(b.X, b.Y, b.X+b.Width, b.Y+b.Height))
	if err != nil {
		emit("scan", 0, map[string]any{"scanId": scanID, "mode": mode}, err)
		return
	}
	go func() {
		var buf bytes.Buffer
		enc := png.Encoder{CompressionLevel: png.BestSpeed}
		e := enc.Encode(&buf, img)
		encoded := base64.StdEncoding.EncodeToString(buf.Bytes())
		if ticket == h.generation.Load() && (w == win.GetForegroundWindow() || game(win.GetForegroundWindow())) {
			emit("scan", 0, map[string]any{"bounds": b, "image": encoded, "scanId": scanID, "mode": mode}, e)
		}
	}()
}

func (h *hotkeys) tick() {
	h.checkDismiss()
	w := win.GetForegroundWindow()
	if w != h.last {
		h.release()
		h.last = w
		active := game(w)
		if active != h.gameActive {
			h.gameActive = active
			var data map[string]any
			if active {
				if b, ok := geometry(w); ok {
					data = map[string]any{"active": true, "bounds": b}
				} else {
					data = map[string]any{"active": true}
				}
			} else {
				data = map[string]any{"active": false}
			}
			emit("game-focus", 0, data, nil)
		}
		if active && h.keys[0].key != 0 {
			err := h.bind()
			fmt.Fprintf(os.Stderr, "PoE 2: проверка=%t, сканирование=%t, крафт=%t, стеш=%t\n", h.bound[0], h.bound[1], h.bound[2], h.bound[3])
			if err != nil {
				emit("warning", 0, nil, err)
			}
		}
	}
	var msg win.MSG
	for win.PeekMessage(&msg, 0, 0, 0, 1) {
		if msg.Message != 0x0312 || msg.WParam < 1 || msg.WParam > 4 || !h.bound[msg.WParam-1] || w != win.GetForegroundWindow() {
			continue
		}
		b, ok := geometry(w)
		if !ok {
			emit("warning", 0, nil, errors.New("Не удалось определить размеры окна PoE 2"))
			continue
		}
		if (msg.WParam == 1 || msg.WParam == 3) && h.copying.Swap(true) {
			continue
		}
		switch msg.WParam {
		case 1:
			ticket := h.generation.Add(1)
			advanced := h.advancedCopy
			emit("checking", 0, map[string]any{"bounds": b}, nil)
			go func() {
				defer h.copying.Store(false)
				// OpenClipboard and CloseClipboard must run on the same thread.
				runtime.LockOSThread()
				defer runtime.UnlockOSThread()
				text, err := copyItem(w, advanced, func() bool { return ticket == h.generation.Load() })
				if ticket == h.generation.Load() {
					emit("item", 0, map[string]any{"bounds": b, "text": text}, err)
				}
			}()
		case 2, 4:
			h.generation.Add(1)
			h.scanSerial++
			scanID := h.scanSerial
			mode := "rewards"
			if msg.WParam == 4 {
				mode = "inventory"
			}
			if h.craftVisible || h.visible {
				// Let Electron hide any visible overlay (previous scan badges, item card, or pinned craft card)
				// BEFORE capturing the screen!
				emit("scan-prepare", 0, map[string]any{"bounds": b, "scanId": scanID, "mode": mode}, nil)
			} else {
				h.captureScan(b, scanID, mode)
			}
		case 3:
			// Craft update hotkey: single manual copy, independent of temporary item price card.
			ticket := h.craftGen.Add(1)
			advanced := h.advancedCopy
			emit("craft-checking", 0, map[string]any{"bounds": b}, nil)
			go func() {
				defer h.copying.Store(false)
				runtime.LockOSThread()
				defer runtime.UnlockOSThread()
				text, err := copyItem(w, advanced, func() bool { return ticket == h.craftGen.Load() })
				if ticket == h.craftGen.Load() {
					emit("craft-item", 0, map[string]any{"bounds": b, "text": text}, err)
				}
			}()
		}
	}
}

func itemText(raw string) (string, error) {
	text := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(raw), "\ufeff"))
	if !(strings.HasPrefix(text, "Item Class:") || strings.HasPrefix(text, "Rarity:")) || !strings.Contains(text, "Rarity:") || !strings.Contains(text, "--------") {
		return "", errors.New("Не получено описание вещи. Проверьте копирование предмета и английский язык игры.")
	}
	return text, nil
}

func allowedOwner(ownerPID, gamePID uint32, hasOwner bool) bool {
	return gamePID != 0 && (!hasOwner || ownerPID == gamePID)
}

func copyKeys(advanced bool) []win.KEYBD_INPUT {
	scans := []uint16{0x1d, 0x2e} // Ctrl+C
	if advanced {
		scans = []uint16{0x1d, 0x38, 0x2e} // Ctrl+Alt+C
	}
	keys := make([]win.KEYBD_INPUT, len(scans))
	for i, scan := range scans {
		keys[i].Type = 1
		keys[i].Ki.WScan = scan
		keys[i].Ki.DwFlags = 8 // KEYEVENTF_SCANCODE
	}
	return keys
}

// Release only the keys Windows accepted, in reverse order.
func sendCopy(advanced bool) bool {
	keys := copyKeys(advanced)
	size := int32(unsafe.Sizeof(keys[0]))
	sent := win.SendInput(uint32(len(keys)), unsafe.Pointer(&keys[0]), size)
	if sent == 0 {
		return false
	}
	if int(sent) == len(keys) {
		time.Sleep(40 * time.Millisecond)
	}
	slices.Reverse(keys[:sent])
	for i := range keys[:sent] {
		keys[i].Ki.DwFlags |= 2
	}
	return win.SendInput(sent, unsafe.Pointer(&keys[0]), size) == sent && int(sent) == len(keys)
}

// Poll only metadata. Read the new clipboard text once while the game has focus.
func copyItem(w win.HWND, advanced bool, active func() bool) (string, error) {
	focus := errors.New("Игра потеряла фокус. Повторите проверку в окне PoE 2.")
	deadline := time.Now().Add(3 * time.Second)
	for down(18) || down(16) || down(17) {
		if !active() || win.GetForegroundWindow() != w {
			return "", focus
		}
		if time.Now().After(deadline) {
			return "", errors.New("Alt, Ctrl или Shift остаётся нажатой. Отпустите клавиши после сочетания.")
		}
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(25 * time.Millisecond)
	if !active() || win.GetForegroundWindow() != w {
		return "", focus
	}
	prior, _, _ := sequence.Call()
	if !sendCopy(advanced) {
		return "", errors.New("Windows не передала команду копирования. Проверьте, что игра и оверлей запущены с одинаковыми правами.")
	}
	deadline = time.Now().Add(1500 * time.Millisecond)
	changed := false
	for time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
		if !active() || win.GetForegroundWindow() != w {
			return "", focus
		}
		next, _, _ := sequence.Call()
		if next == prior {
			continue
		}
		changed = true
		if !win.OpenClipboard(0) {
			continue
		}
		defer win.CloseClipboard()
		own, _, _ := owner.Call()
		if !allowedOwner(pid(win.HWND(own)), pid(w), own != 0) {
			return "", errors.New("Буфер обмена изменило другое приложение. Проверьте менеджер буфера обмена.")
		}
		if win.GetForegroundWindow() != w {
			return "", focus
		}
		mem := win.HGLOBAL(win.GetClipboardData(13))
		size, _, _ := globalSize.Call(uintptr(mem))
		if size < 2 || size > 131072 {
			return "", errors.New("В буфере нет текстового описания предмета.")
		}
		ptr := win.GlobalLock(mem)
		if ptr == nil {
			return "", errors.New("Windows не разрешила прочитать текст из буфера.")
		}
		defer win.GlobalUnlock(mem)
		return itemText(windows.UTF16ToString(unsafe.Slice((*uint16)(ptr), int(size/2))))
	}
	if changed {
		return "", errors.New("Буфер обмена занят другой программой.")
	}
	if advanced {
		return "", errors.New("PoE 2 не обновила буфер. Проверьте Ctrl+Alt+C или отключите копирование тиров в настройках.")
	}
	return "", errors.New("PoE 2 не обновила буфер. Проверьте Ctrl+C на предмете.")
}
