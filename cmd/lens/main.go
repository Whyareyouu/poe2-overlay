package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"sync"
	"time"
)

type command struct {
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
			case "bind":
				emit("response", c.ID, nil, h.configure(c.Item, c.Scan))
			default:
				emit("response", c.ID, nil, fmt.Errorf("неизвестный запрос"))
			}
		case <-ticker.C:
			h.tick()
		}
	}
}
