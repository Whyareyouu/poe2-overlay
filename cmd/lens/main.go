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
	Visible, CraftVisible, AdvancedCopy                 bool
	ID, ScanID                                          int
	Op, Item, Scan, Inventory, Craft, Mode              string
	League, Key, Text, SessionID, OperationID           string
	BuildID, Name                                       string
	Bounds                                              *bounds
	Session                                             *market.CraftSessionRecord
	Commit                                              *market.CraftCommitRequest
	Confirmed                                           []market.CraftExpense
	Build                                               *market.BuildRecord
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
		sc.Buffer(make([]byte, 4096), 8<<20)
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
				h.craftVisible = c.CraftVisible
				if !c.Visible {
					h.generation.Add(1)
				}
				h.buttons = pressedButtons()
				emit("response", c.ID, nil, nil)
			case "capture":
				if c.Bounds == nil {
					emit("response", c.ID, nil, fmt.Errorf("отсутствуют координаты захвата"))
					continue
				}
				h.captureScan(*c.Bounds, c.ScanID, c.Mode)
				emit("response", c.ID, nil, nil)
			case "bind":
				initial := h.keys[0].key == 0
				craftKey := c.Craft
				if craftKey == "" {
					craftKey = "Alt+C"
				}
				invKey := c.Inventory
				if invKey == "" {
					invKey = "Alt+I"
				}
				err := h.configure(c.Item, c.Scan, craftKey, invKey)
				// On first bind the item hotkey can work even if scan/craft conflicts.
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
			case "craft_load":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				rec, err := store.LoadCraftSession(c.SessionID)
				emit("response", c.ID, rec, err)
			case "craft_save":
				if dbErr != nil || c.Session == nil {
					err := dbErr
					if err == nil {
						err = fmt.Errorf("нет данных сессии")
					}
					emit("response", c.ID, nil, err)
					continue
				}
				ver, err := store.SaveCraftSession(*c.Session)
				emit("response", c.ID, map[string]any{"version": ver}, err)
			case "craft_commit_step":
				if dbErr != nil || c.Commit == nil {
					err := dbErr
					if err == nil {
						err = fmt.Errorf("нет данных шага")
					}
					emit("response", c.ID, nil, err)
					continue
				}
				res, err := store.CommitCraftStep(*c.Commit)
				emit("response", c.ID, res, err)
			case "craft_edit_step":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				res, err := store.EditCraftStep(c.SessionID, c.OperationID, c.Confirmed)
				emit("response", c.ID, res, err)
			case "craft_reset":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				err := store.ResetCraftSession(c.SessionID)
				emit("response", c.ID, nil, err)
			case "craft_list":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				list, err := store.ListCraftSessions()
				emit("response", c.ID, list, err)
			case "craft_undo_step":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				res, err := store.UndoLastCraftStep(c.SessionID)
				emit("response", c.ID, res, err)
			case "build_list":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				list, err := store.ListBuilds()
				emit("response", c.ID, list, err)
			case "build_load":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				rec, err := store.LoadBuild(c.BuildID)
				emit("response", c.ID, rec, err)
			case "build_create":
				if dbErr != nil || c.Build == nil {
					err := dbErr
					if err == nil {
						err = fmt.Errorf("нет данных билда")
					}
					emit("response", c.ID, nil, err)
					continue
				}
				rec, err := store.CreateBuild(*c.Build)
				emit("response", c.ID, rec, err)
			case "build_save_draft":
				if dbErr != nil || c.Build == nil {
					err := dbErr
					if err == nil {
						err = fmt.Errorf("нет данных черновика")
					}
					emit("response", c.ID, nil, err)
					continue
				}
				err := store.SaveBuildDraft(*c.Build)
				emit("response", c.ID, nil, err)
			case "build_commit":
				if dbErr != nil || c.Build == nil {
					err := dbErr
					if err == nil {
						err = fmt.Errorf("нет данных билда")
					}
					emit("response", c.ID, nil, err)
					continue
				}
				rec, err := store.CommitBuild(*c.Build)
				emit("response", c.ID, rec, err)
			case "build_discard_draft":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				rec, err := store.DiscardBuildDraft(c.BuildID)
				emit("response", c.ID, rec, err)
			case "build_rename":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				err := store.RenameBuild(c.BuildID, c.Name)
				emit("response", c.ID, nil, err)
			case "build_delete":
				if dbErr != nil {
					emit("response", c.ID, nil, dbErr)
					continue
				}
				err := store.DeleteBuild(c.BuildID)
				emit("response", c.ID, nil, err)
			default:
				emit("response", c.ID, nil, fmt.Errorf("неизвестный запрос"))
			}
		case <-ticker.C:
			h.tick()
		}
	}
}
