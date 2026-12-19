package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"poe2overlay/internal/market"
	"runtime"
	"sync"
	"time"
)

type command struct {
	Visible, AdvancedCopy             bool
	ID                                int
	Op, Item, Scan, League, Key, Text string
}

var out = json.NewEncoder(os.Stdout)
var mu sync.Mutex

func emit(kind string, id int, data any, err error) {
	mu.Lock()
	defer mu.Unlock()
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	if e := out.Encode(map[string]any{"kind": kind, "id": id, "data": data, "error": msg}); e != nil {
		fmt.Fprintln(os.Stderr, e)
	}
}
func main() {
	runtime.LockOSThread()
	dpi.Call(^uintptr(3))
	requests := make(chan command)
	go func() {
		defer close(requests)
		sc := bufio.NewScanner(os.Stdin)
		sc.Buffer(make([]byte, 4096), 1<<20)
		for sc.Scan() {
			var c command
			if json.Unmarshal(sc.Bytes(), &c) == nil {
				requests <- c
			}
		}
	}()
	dir := "."
	if len(os.Args) > 1 {
		dir = os.Args[1]
	}
	store, dbErr := market.Open(filepath.Join(dir, "market.sqlite"))
	if dbErr == nil {
		defer store.Close()
	}
	var h hotkeys
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	defer h.release()
	for {
		select {
		case c, ok := <-requests:
			if !ok {
				return
			}
			switch c.Op {
			case "watch":
				h.visible = c.Visible
				if !c.Visible {
					h.generation.Add(1)
				}
				h.buttons = pressedButtons()
				emit("response", c.ID, nil, nil)
			case "bind":
				initial := h.keys[0].key == 0
				err := h.configure(c.Item, c.Scan)
				// On first bind the item hotkey can work even if scan conflicts.
				if err == nil || initial {
					h.advancedCopy = c.AdvancedCopy
				}
				emit("response", c.ID, nil, err)
			case "book", "cache", "predict":
				go func(c command) {
					ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
					defer cancel()
					var value any
					err := dbErr
					if err == nil {
						switch c.Op {
						case "cache":
							value = store.Cached(c.League)
						case "book":
							value, err = store.Refresh(ctx, c.League)
						case "predict":
							value, err = market.Predict(ctx, c.Key, c.Text, c.League)
						}
					}
					emit("response", c.ID, value, err)
				}(c)
			default:
				emit("response", c.ID, nil, fmt.Errorf("неизвестный запрос"))
			}
		case <-ticker.C:
			h.tick()
		}
	}
}
