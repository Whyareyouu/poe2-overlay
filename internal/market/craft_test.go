package market

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

func TestCraftHistoryAtomicIdempotentAndReload(t *testing.T) {
	file := filepath.Join(t.TempDir(), "market.sqlite")
	store, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	price := 1.0
	req := CraftCommitRequest{
		SessionID:       "active",
		ExpectedVersion: 1,
		League:          "Standard",
		CatalogPatch:    "1.0.0.5.3",
		State:           json.RawMessage(`{"item":{"rarity":"Rare"}}`),
		Step: CraftStep{
			OperationID: "op-1",
			ActionLabel: "Exalted Orb",
			Before:      json.RawMessage(`{"rarity":"Rare","affixes":[]}`),
			After:       json.RawMessage(`{"rarity":"Rare","affixes":[{"modId":"A"}]}`),
			Proposed:    []CraftExpense{{ItemID: "ex", Name: "Exalted Orb", Quantity: 1, UnitPrice: &price, PriceKnown: true}},
			Confirmed:   []CraftExpense{{ItemID: "ex", Name: "Exalted Orb", Quantity: 3, UnitPrice: &price, PriceKnown: true}},
			League:      "Standard",
			Rates:       map[string]float64{"exalted": 1, "chaos": 10, "divine": 200},
			CalcVersion: "1.0",
		},
	}

	// 1. Commit 3 Exalted instead of proposed 1.
	res, err := store.CommitCraftStep(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.Version != 2 || res.Duplicated || len(res.Steps) != 1 || res.Steps[0].Confirmed[0].Quantity != 3 {
		t.Fatalf("unexpected commit result: %+v", res)
	}

	// 2. Duplicate operationId is idempotent and does NOT duplicate step/expenses.
	dup, err := store.CommitCraftStep(req)
	if err != nil {
		t.Fatal(err)
	}
	if !dup.Duplicated || len(dup.Steps) != 1 {
		t.Fatalf("duplicate should be idempotent: %+v", dup)
	}

	// 3. Stale expectedVersion is rejected without modifying session.
	staleReq := req
	staleReq.Step.OperationID = "op-2"
	staleReq.ExpectedVersion = 1 // actual version is 2
	if _, err := store.CommitCraftStep(staleReq); !errors.Is(err, ErrStaleSession) {
		t.Fatalf("expected ErrStaleSession, got %v", err)
	}

	// 4. Editing recorded step updates expenses atomically once.
	edited, err := store.EditCraftStep("active", "op-1", []CraftExpense{
		{ItemID: "ex", Name: "Exalted Orb", Quantity: 2, UnitPrice: &price, PriceKnown: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(edited.Steps) != 1 || edited.Steps[0].Confirmed[0].Quantity != 2 {
		t.Fatalf("edit failed: %+v", edited)
	}

	// 5. Reopen SQLite after simulated app restart and verify persistence.
	store.Close()
	reopened, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	loaded, err := reopened.LoadCraftSession("active")
	if err != nil || loaded == nil {
		t.Fatalf("reload failed: %v %+v", err, loaded)
	}
	if loaded.Version != 3 || len(loaded.Steps) != 1 || loaded.Steps[0].Confirmed[0].Quantity != 2 {
		t.Fatalf("unexpected reloaded session: %+v", loaded)
	}

	// 6. Save a second project and verify ListCraftSessions returns both.
	if _, err := reopened.SaveCraftSession(CraftSessionRecord{
		ID:           "proj-boots",
		Version:      1,
		League:       "Standard",
		CatalogPatch: "1.0.0.5.3",
		State:        json.RawMessage(`{"title":"Ботинки ES","item":{"baseId":"Boots1"}}`),
	}); err != nil {
		t.Fatal(err)
	}
	list, err := reopened.ListCraftSessions()
	if err != nil || len(list) != 2 {
		t.Fatalf("expected 2 projects, got %d (%v)", len(list), err)
	}

	// 7. UndoLastCraftStep atomically removes the step and restores before_json!
	undone, err := reopened.UndoLastCraftStep("active")
	if err != nil {
		t.Fatal(err)
	}
	if len(undone.Steps) != 0 || undone.Version != 4 {
		t.Fatalf("unexpected undo result: %+v", undone)
	}
	afterUndo, err := reopened.LoadCraftSession("active")
	if err != nil || len(afterUndo.Steps) != 0 || afterUndo.Version != 4 {
		t.Fatalf("unexpected state after undo: %+v %v", afterUndo, err)
	}
}
