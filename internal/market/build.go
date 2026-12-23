package market

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

type BuildSummary struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	ClassID      string `json:"classId"`
	Level        int    `json:"level"`
	PatchVersion string `json:"patchVersion"`
	HasDraft     bool   `json:"hasDraft"`
	CreatedAt    int64  `json:"createdAt"`
	UpdatedAt    int64  `json:"updatedAt"`
}

type BuildRecord struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	ClassID      string          `json:"classId"`
	Level        int             `json:"level"`
	PatchVersion string          `json:"patchVersion"`
	Saved        json.RawMessage `json:"saved"`
	Draft        json.RawMessage `json:"draft,omitempty"`
	HasDraft     bool            `json:"hasDraft"`
	CreatedAt    int64           `json:"createdAt"`
	UpdatedAt    int64           `json:"updatedAt"`
}

var ErrBuildNotFound = errors.New("билд не найден")

func (s *Store) migrateBuild() error {
	var current int
	_ = s.db.QueryRow("SELECT COALESCE(MAX(version), 0) FROM schema_migrations").Scan(&current)
	if current < 2 {
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		stmts := []string{
			`CREATE TABLE IF NOT EXISTS builds (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				class_id TEXT NOT NULL DEFAULT '',
				level INTEGER NOT NULL DEFAULT 1,
				patch_version TEXT NOT NULL DEFAULT '',
				saved_json TEXT NOT NULL,
				draft_json TEXT,
				has_draft INTEGER NOT NULL DEFAULT 0,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			)`,
			`CREATE INDEX IF NOT EXISTS idx_builds_updated ON builds(updated_at DESC)`,
			`INSERT INTO schema_migrations(version, applied_at) VALUES(2, ?)`,
		}
		for i, stmt := range stmts {
			if i == len(stmts)-1 {
				_, err = tx.Exec(stmt, s.now().Unix())
			} else {
				_, err = tx.Exec(stmt)
			}
			if err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) ListBuilds() ([]BuildSummary, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	rows, err := s.db.Query(
		`SELECT id, name, class_id, level, patch_version, has_draft, created_at, updated_at
		 FROM builds ORDER BY updated_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []BuildSummary{}
	for rows.Next() {
		var b BuildSummary
		var hasDraft int
		if err := rows.Scan(
			&b.ID, &b.Name, &b.ClassID, &b.Level, &b.PatchVersion,
			&hasDraft, &b.CreatedAt, &b.UpdatedAt,
		); err != nil {
			return nil, err
		}
		b.HasDraft = hasDraft != 0
		out = append(out, b)
	}
	return out, rows.Err()
}

func (s *Store) loadBuildLocked(id string) (*BuildRecord, error) {
	var rec BuildRecord
	var savedStr string
	var draftStr sql.NullString
	var hasDraft int
	err := s.db.QueryRow(
		`SELECT id, name, class_id, level, patch_version, saved_json, draft_json, has_draft, created_at, updated_at
		 FROM builds WHERE id=?`,
		id,
	).Scan(
		&rec.ID, &rec.Name, &rec.ClassID, &rec.Level, &rec.PatchVersion,
		&savedStr, &draftStr, &hasDraft, &rec.CreatedAt, &rec.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrBuildNotFound
	}
	if err != nil {
		return nil, err
	}
	rec.Saved = json.RawMessage(savedStr)
	if draftStr.Valid && draftStr.String != "" {
		rec.Draft = json.RawMessage(draftStr.String)
	}
	rec.HasDraft = hasDraft != 0
	return &rec, nil
}

func (s *Store) LoadBuild(id string) (*BuildRecord, error) {
	if id == "" {
		return nil, ErrBuildNotFound
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.loadBuildLocked(id)
}

func (s *Store) CreateBuild(rec BuildRecord) (*BuildRecord, error) {
	if rec.ID == "" {
		return nil, fmt.Errorf("отсутствует идентификатор билда")
	}
	if len(rec.Saved) == 0 {
		return nil, fmt.Errorf("отсутствуют данные билда")
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	now := s.now().UnixMilli()
	if rec.CreatedAt == 0 {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now
	rec.HasDraft = false
	rec.Draft = nil
	_, err := s.db.Exec(
		`INSERT INTO builds(id, name, class_id, level, patch_version, saved_json, draft_json, has_draft, created_at, updated_at)
		 VALUES(?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)`,
		rec.ID, rec.Name, rec.ClassID, rec.Level, rec.PatchVersion,
		string(rec.Saved), rec.CreatedAt, rec.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (s *Store) SaveBuildDraft(rec BuildRecord) error {
	if rec.ID == "" {
		return fmt.Errorf("отсутствует идентификатор билда")
	}
	if len(rec.Draft) == 0 {
		return fmt.Errorf("отсутствуют данные черновика")
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	now := s.now().UnixMilli()
	res, err := s.db.Exec(
		`UPDATE builds SET draft_json=?, has_draft=1, updated_at=? WHERE id=?`,
		string(rec.Draft), now, rec.ID,
	)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrBuildNotFound
	}
	return nil
}

// CommitBuild atomically writes the main saved build and clears the draft in one transaction.
func (s *Store) CommitBuild(rec BuildRecord) (*BuildRecord, error) {
	if rec.ID == "" {
		return nil, fmt.Errorf("отсутствует идентификатор билда")
	}
	if len(rec.Saved) == 0 {
		return nil, fmt.Errorf("отсутствуют данные билда")
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	now := s.now().UnixMilli()
	res, err := tx.Exec(
		`UPDATE builds
		 SET name=?, class_id=?, level=?, patch_version=?, saved_json=?, draft_json=NULL, has_draft=0, updated_at=?
		 WHERE id=?`,
		rec.Name, rec.ClassID, rec.Level, rec.PatchVersion, string(rec.Saved), now, rec.ID,
	)
	if err != nil {
		_ = tx.Rollback()
		return nil, err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		_ = tx.Rollback()
		return nil, ErrBuildNotFound
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.loadBuildLocked(rec.ID)
}

func (s *Store) DiscardBuildDraft(id string) (*BuildRecord, error) {
	if id == "" {
		return nil, ErrBuildNotFound
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	now := s.now().UnixMilli()
	res, err := s.db.Exec(
		`UPDATE builds SET draft_json=NULL, has_draft=0, updated_at=? WHERE id=?`,
		now, id,
	)
	if err != nil {
		return nil, err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return nil, ErrBuildNotFound
	}
	return s.loadBuildLocked(id)
}

func (s *Store) RenameBuild(id, name string) error {
	if id == "" || name == "" {
		return fmt.Errorf("нужны идентификатор и название билда")
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	now := s.now().UnixMilli()
	res, err := s.db.Exec(
		`UPDATE builds SET name=?, updated_at=? WHERE id=?`,
		name, now, id,
	)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrBuildNotFound
	}
	return nil
}

func (s *Store) DeleteBuild(id string) error {
	if id == "" {
		return ErrBuildNotFound
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	res, err := s.db.Exec(`DELETE FROM builds WHERE id=?`, id)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrBuildNotFound
	}
	return nil
}
