package market

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

func TestBuildDraftCommitDiscardAndReload(t *testing.T) {
	file := filepath.Join(t.TempDir(), "market.sqlite")
	store, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	// 1. Create a build.
	created, err := store.CreateBuild(BuildRecord{
		ID:           "b-1",
		Name:         "Spark Stormweaver",
		ClassID:      "sorceress",
		Level:        88,
		PatchVersion: "0.3.0",
		Saved:        json.RawMessage(`{"id":"b-1","name":"Spark Stormweaver","level":88}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.HasDraft {
		t.Fatalf("new build should not have draft")
	}

	// 2. Auto-save a draft (e.g. chest swapped while spirit deficit exists).
	if err := store.SaveBuildDraft(BuildRecord{
		ID:    "b-1",
		Draft: json.RawMessage(`{"id":"b-1","name":"Spark Stormweaver","level":88,"chest":"New"}`),
	}); err != nil {
		t.Fatal(err)
	}

	// 3. Reopen SQLite to simulate app restart: draft must persist alongside saved version.
	store.Close()
	reopened, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()

	loaded, err := reopened.LoadBuild("b-1")
	if err != nil {
		t.Fatal(err)
	}
	if !loaded.HasDraft || string(loaded.Draft) != `{"id":"b-1","name":"Spark Stormweaver","level":88,"chest":"New"}` {
		t.Fatalf("expected persisted draft, got %+v", loaded)
	}
	if string(loaded.Saved) != `{"id":"b-1","name":"Spark Stormweaver","level":88}` {
		t.Fatalf("saved build must remain untouched while draft exists: %s", string(loaded.Saved))
	}

	// 4. Discard draft restores saved version and clears draft.
	discarded, err := reopened.DiscardBuildDraft("b-1")
	if err != nil {
		t.Fatal(err)
	}
	if discarded.HasDraft || len(discarded.Draft) != 0 {
		t.Fatalf("draft should be cleared after discard: %+v", discarded)
	}

	// 5. Save new draft and atomically commit it.
	if err := reopened.SaveBuildDraft(BuildRecord{
		ID:    "b-1",
		Draft: json.RawMessage(`{"id":"b-1","name":"Spark Stormweaver","level":90}`),
	}); err != nil {
		t.Fatal(err)
	}
	committed, err := reopened.CommitBuild(BuildRecord{
		ID:           "b-1",
		Name:         "Spark Stormweaver v2",
		ClassID:      "sorceress",
		Level:        90,
		PatchVersion: "0.3.0",
		Saved:        json.RawMessage(`{"id":"b-1","name":"Spark Stormweaver v2","level":90}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if committed.HasDraft || len(committed.Draft) != 0 || committed.Level != 90 || committed.Name != "Spark Stormweaver v2" {
		t.Fatalf("unexpected commit result: %+v", committed)
	}

	// 6. Rename, list, delete.
	if err := reopened.RenameBuild("b-1", "Spark Endgame"); err != nil {
		t.Fatal(err)
	}
	list, err := reopened.ListBuilds()
	if err != nil || len(list) != 1 || list[0].Name != "Spark Endgame" {
		t.Fatalf("unexpected build list: %+v %v", list, err)
	}
	if err := reopened.DeleteBuild("b-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.LoadBuild("b-1"); !errors.Is(err, ErrBuildNotFound) {
		t.Fatalf("expected ErrBuildNotFound after delete, got %v", err)
	}
}
