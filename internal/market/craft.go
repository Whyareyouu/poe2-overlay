package market

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

type CraftExpense struct {
	ItemID     string   `json:"itemId"`
	Name       string   `json:"name"`
	Quantity   int      `json:"quantity"`
	UnitPrice  *float64 `json:"unitPrice"`
	PriceKnown bool     `json:"priceKnown"`
}

type CraftStep struct {
	OperationID string             `json:"operationId"`
	Seq         int                `json:"seq"`
	Version     int                `json:"version"`
	ActionLabel string             `json:"actionLabel"`
	Before      json.RawMessage    `json:"before"`
	After       json.RawMessage    `json:"after"`
	Proposed    []CraftExpense     `json:"proposed"`
	Confirmed   []CraftExpense     `json:"confirmed"`
	League      string             `json:"league"`
	Rates       map[string]float64 `json:"rates"`
	CalcVersion string             `json:"calcVersion"`
	Forecast    json.RawMessage    `json:"forecast,omitempty"`
	CreatedAt   int64              `json:"createdAt"`
}

type CraftSessionRecord struct {
	ID           string          `json:"id"`
	Version      int             `json:"version"`
	League       string          `json:"league"`
	CatalogPatch string          `json:"catalogPatch"`
	State        json.RawMessage `json:"state"`
	UpdatedAt    int64           `json:"updatedAt"`
	Steps        []CraftStep     `json:"steps"`
}

type CraftCommitRequest struct {
	SessionID       string          `json:"sessionId"`
	ExpectedVersion int             `json:"expectedVersion"`
	League          string          `json:"league"`
	CatalogPatch    string          `json:"catalogPatch"`
	State           json.RawMessage `json:"state"`
	Step            CraftStep       `json:"step"`
}

type CraftSessionSummary struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	League     string `json:"league"`
	BaseID     string `json:"baseId"`
	StepsCount int    `json:"stepsCount"`
	UpdatedAt  int64  `json:"updatedAt"`
}

type CraftUndoResult struct {
	Version int             `json:"version"`
	Before  json.RawMessage `json:"before"`
	Steps   []CraftStep     `json:"steps"`
}

type CraftCommitResult struct {
	Version    int         `json:"version"`
	Duplicated bool        `json:"duplicated"`
	Steps      []CraftStep `json:"steps"`
}

var ErrStaleSession = errors.New("версия сессии крафта устарела")

func (s *Store) migrateCraft() error {
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		version INTEGER PRIMARY KEY,
		applied_at INTEGER NOT NULL
	)`); err != nil {
		return err
	}
	var current int
	_ = s.db.QueryRow("SELECT COALESCE(MAX(version), 0) FROM schema_migrations").Scan(&current)
	if current < 1 {
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		stmts := []string{
			`CREATE TABLE IF NOT EXISTS craft_sessions (
				id TEXT PRIMARY KEY,
				version INTEGER NOT NULL,
				league TEXT NOT NULL,
				catalog_patch TEXT NOT NULL,
				state_json TEXT NOT NULL,
				updated_at INTEGER NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS craft_steps (
				operation_id TEXT PRIMARY KEY,
				session_id TEXT NOT NULL,
				seq INTEGER NOT NULL,
				version INTEGER NOT NULL,
				action_label TEXT NOT NULL,
				before_json TEXT NOT NULL,
				after_json TEXT NOT NULL,
				proposed_json TEXT NOT NULL,
				confirmed_json TEXT NOT NULL,
				league TEXT NOT NULL,
				rates_json TEXT NOT NULL,
				calc_version TEXT NOT NULL,
				forecast_json TEXT,
				created_at INTEGER NOT NULL
			)`,
			`CREATE INDEX IF NOT EXISTS idx_craft_steps_session ON craft_steps(session_id, seq)`,
			`CREATE TABLE IF NOT EXISTS craft_expenses (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				operation_id TEXT NOT NULL,
				session_id TEXT NOT NULL,
				item_id TEXT NOT NULL,
				item_name TEXT NOT NULL,
				quantity INTEGER NOT NULL,
				unit_price REAL,
				price_known INTEGER NOT NULL,
				league TEXT NOT NULL
			)`,
			`CREATE INDEX IF NOT EXISTS idx_craft_expenses_op ON craft_expenses(operation_id)`,
			`INSERT INTO schema_migrations(version, applied_at) VALUES(1, ?)`,
		}
		for i, stmt := range stmts {
			if i == len(stmts)-1 {
				_, err = tx.Exec(stmt, time.Now().Unix())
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

func (s *Store) LoadCraftSession(id string) (*CraftSessionRecord, error) {
	if id == "" {
		id = "active"
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	var rec CraftSessionRecord
	var stateStr string
	err := s.db.QueryRow(
		"SELECT id, version, league, catalog_patch, state_json, updated_at FROM craft_sessions WHERE id=?",
		id,
	).Scan(&rec.ID, &rec.Version, &rec.League, &rec.CatalogPatch, &stateStr, &rec.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	rec.State = json.RawMessage(stateStr)
	steps, err := s.loadStepsLocked(id)
	if err != nil {
		return nil, err
	}
	rec.Steps = steps
	return &rec, nil
}

func (s *Store) loadStepsLocked(sessionID string) ([]CraftStep, error) {
	rows, err := s.db.Query(
		`SELECT operation_id, seq, version, action_label, before_json, after_json,
		        proposed_json, confirmed_json, league, rates_json, calc_version, forecast_json, created_at
		 FROM craft_steps WHERE session_id=? ORDER BY seq ASC`,
		sessionID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	steps := []CraftStep{}
	for rows.Next() {
		var st CraftStep
		var beforeStr, afterStr, propStr, confStr, ratesStr string
		var forecastStr sql.NullString
		if err := rows.Scan(
			&st.OperationID, &st.Seq, &st.Version, &st.ActionLabel,
			&beforeStr, &afterStr, &propStr, &confStr,
			&st.League, &ratesStr, &st.CalcVersion, &forecastStr, &st.CreatedAt,
		); err != nil {
			return nil, err
		}
		st.Before = json.RawMessage(beforeStr)
		st.After = json.RawMessage(afterStr)
		_ = json.Unmarshal([]byte(propStr), &st.Proposed)
		_ = json.Unmarshal([]byte(confStr), &st.Confirmed)
		_ = json.Unmarshal([]byte(ratesStr), &st.Rates)
		if forecastStr.Valid && forecastStr.String != "" {
			st.Forecast = json.RawMessage(forecastStr.String)
		}
		steps = append(steps, st)
	}
	return steps, rows.Err()
}

func (s *Store) SaveCraftSession(rec CraftSessionRecord) (int, error) {
	if rec.ID == "" {
		rec.ID = "active"
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	now := time.Now().Unix()
	if rec.Version <= 0 {
		rec.Version = 1
	}
	_, err := s.db.Exec(
		`INSERT INTO craft_sessions(id, version, league, catalog_patch, state_json, updated_at)
		 VALUES(?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   version=excluded.version,
		   league=excluded.league,
		   catalog_patch=excluded.catalog_patch,
		   state_json=excluded.state_json,
		   updated_at=excluded.updated_at`,
		rec.ID, rec.Version, rec.League, rec.CatalogPatch, string(rec.State), now,
	)
	return rec.Version, err
}

// CommitCraftStep atomically records one crafting step and its confirmed expense rows.
// Duplicate operationId is idempotent; stale expectedVersion is rejected.
func (s *Store) CommitCraftStep(req CraftCommitRequest) (*CraftCommitResult, error) {
	if req.SessionID == "" {
		req.SessionID = "active"
	}
	if req.Step.OperationID == "" {
		return nil, errors.New("отсутствует идентификатор операции")
	}
	s.lock.Lock()
	defer s.lock.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	// 1. Idempotency check: has this operationId already been committed?
	var existingVer int
	err = tx.QueryRow("SELECT version FROM craft_steps WHERE operation_id=?", req.Step.OperationID).Scan(&existingVer)
	if err == nil {
		var curVer int
		_ = tx.QueryRow("SELECT version FROM craft_sessions WHERE id=?", req.SessionID).Scan(&curVer)
		if err := tx.Commit(); err != nil {
			return nil, err
		}
		steps, err := s.loadStepsLocked(req.SessionID)
		if err != nil {
			return nil, err
		}
		return &CraftCommitResult{Version: curVer, Duplicated: true, Steps: steps}, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}

	// 2. Optimistic concurrency check on session version.
	var curVer int
	err = tx.QueryRow("SELECT version FROM craft_sessions WHERE id=?", req.SessionID).Scan(&curVer)
	if errors.Is(err, sql.ErrNoRows) {
		curVer = req.ExpectedVersion
	} else if err != nil {
		return nil, err
	} else if curVer != req.ExpectedVersion {
		return nil, fmt.Errorf("%w (ожидалась %d, актуальна %d)", ErrStaleSession, req.ExpectedVersion, curVer)
	}

	var maxSeq int
	_ = tx.QueryRow("SELECT COALESCE(MAX(seq), 0) FROM craft_steps WHERE session_id=?", req.SessionID).Scan(&maxSeq)

	nextVer := curVer + 1
	seq := maxSeq + 1
	now := time.Now().Unix()
	if req.Step.CreatedAt <= 0 {
		req.Step.CreatedAt = now
	}

	filtered := make([]CraftExpense, 0, len(req.Step.Confirmed))
	for _, e := range req.Step.Confirmed {
		if e.Quantity > 0 {
			filtered = append(filtered, e)
		}
	}
	propJSON, _ := json.Marshal(req.Step.Proposed)
	confJSON, _ := json.Marshal(filtered)
	ratesJSON, _ := json.Marshal(req.Step.Rates)
	var forecastVal any
	if len(req.Step.Forecast) > 0 {
		forecastVal = string(req.Step.Forecast)
	}

	if _, err := tx.Exec(
		`INSERT INTO craft_steps(
			operation_id, session_id, seq, version, action_label,
			before_json, after_json, proposed_json, confirmed_json,
			league, rates_json, calc_version, forecast_json, created_at
		) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		req.Step.OperationID, req.SessionID, seq, nextVer, req.Step.ActionLabel,
		string(req.Step.Before), string(req.Step.After), string(propJSON), string(confJSON),
		req.Step.League, string(ratesJSON), req.Step.CalcVersion, forecastVal, req.Step.CreatedAt,
	); err != nil {
		return nil, err
	}

	for _, e := range filtered {
		known := 0
		if e.PriceKnown {
			known = 1
		}
		if _, err := tx.Exec(
			`INSERT INTO craft_expenses(operation_id, session_id, item_id, item_name, quantity, unit_price, price_known, league)
			 VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
			req.Step.OperationID, req.SessionID, e.ItemID, e.Name, e.Quantity, e.UnitPrice, known, req.Step.League,
		); err != nil {
			return nil, err
		}
	}

	if _, err := tx.Exec(
		`INSERT INTO craft_sessions(id, version, league, catalog_patch, state_json, updated_at)
		 VALUES(?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   version=excluded.version,
		   league=excluded.league,
		   catalog_patch=excluded.catalog_patch,
		   state_json=excluded.state_json,
		   updated_at=excluded.updated_at`,
		req.SessionID, nextVer, req.League, req.CatalogPatch, string(req.State), now,
	); err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	steps, err := s.loadStepsLocked(req.SessionID)
	if err != nil {
		return nil, err
	}
	return &CraftCommitResult{Version: nextVer, Duplicated: false, Steps: steps}, nil
}

// EditCraftStep atomically updates confirmed expenses of an existing step,
// changing the historical total exactly once.
func (s *Store) EditCraftStep(sessionID, operationID string, confirmed []CraftExpense) (*CraftCommitResult, error) {
	if sessionID == "" {
		sessionID = "active"
	}
	s.lock.Lock()
	defer s.lock.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var league string
	if err := tx.QueryRow("SELECT league FROM craft_steps WHERE operation_id=? AND session_id=?", operationID, sessionID).Scan(&league); err != nil {
		return nil, errors.New("запись шага не найдена")
	}

	filtered := make([]CraftExpense, 0, len(confirmed))
	for _, e := range confirmed {
		if e.Quantity > 0 {
			filtered = append(filtered, e)
		}
	}
	confJSON, _ := json.Marshal(filtered)
	if _, err := tx.Exec("UPDATE craft_steps SET confirmed_json=? WHERE operation_id=?", string(confJSON), operationID); err != nil {
		return nil, err
	}
	if _, err := tx.Exec("DELETE FROM craft_expenses WHERE operation_id=?", operationID); err != nil {
		return nil, err
	}
	for _, e := range filtered {
		known := 0
		if e.PriceKnown {
			known = 1
		}
		if _, err := tx.Exec(
			`INSERT INTO craft_expenses(operation_id, session_id, item_id, item_name, quantity, unit_price, price_known, league)
			 VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
			operationID, sessionID, e.ItemID, e.Name, e.Quantity, e.UnitPrice, known, league,
		); err != nil {
			return nil, err
		}
	}

	var curVer int
	_ = tx.QueryRow("SELECT version FROM craft_sessions WHERE id=?", sessionID).Scan(&curVer)
	nextVer := curVer + 1
	_, _ = tx.Exec("UPDATE craft_sessions SET version=?, updated_at=? WHERE id=?", nextVer, time.Now().Unix(), sessionID)

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	steps, err := s.loadStepsLocked(sessionID)
	if err != nil {
		return nil, err
	}
	return &CraftCommitResult{Version: nextVer, Duplicated: false, Steps: steps}, nil
}

func (s *Store) ResetCraftSession(sessionID string) error {
	if sessionID == "" {
		sessionID = "active"
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec("DELETE FROM craft_expenses WHERE session_id=?", sessionID); err != nil {
		return err
	}
	if _, err := tx.Exec("DELETE FROM craft_steps WHERE session_id=?", sessionID); err != nil {
		return err
	}
	if _, err := tx.Exec("DELETE FROM craft_sessions WHERE id=?", sessionID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) ListCraftSessions() ([]CraftSessionSummary, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	rows, err := s.db.Query(
		`SELECT cs.id, cs.league, cs.state_json, cs.updated_at,
		        (SELECT COUNT(*) FROM craft_steps st WHERE st.session_id = cs.id)
		 FROM craft_sessions cs
		 ORDER BY cs.updated_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CraftSessionSummary{}
	for rows.Next() {
		var id, league, stateStr string
		var updatedAt int64
		var stepsCount int
		if err := rows.Scan(&id, &league, &stateStr, &updatedAt, &stepsCount); err != nil {
			return nil, err
		}
		var meta struct {
			Title string `json:"title"`
			Item  struct {
				BaseID string `json:"baseId"`
			} `json:"item"`
		}
		_ = json.Unmarshal([]byte(stateStr), &meta)
		out = append(out, CraftSessionSummary{
			ID:         id,
			Title:      meta.Title,
			League:     league,
			BaseID:     meta.Item.BaseID,
			StepsCount: stepsCount,
			UpdatedAt:  updatedAt,
		})
	}
	return out, rows.Err()
}

// UndoLastCraftStep atomically removes the latest recorded step and restores
// the item snapshot from its before_json.
func (s *Store) UndoLastCraftStep(sessionID string) (*CraftUndoResult, error) {
	if sessionID == "" {
		sessionID = "active"
	}
	s.lock.Lock()
	defer s.lock.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var opID, beforeStr string
	err = tx.QueryRow(
		`SELECT operation_id, before_json FROM craft_steps
		 WHERE session_id=? ORDER BY seq DESC LIMIT 1`,
		sessionID,
	).Scan(&opID, &beforeStr)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errors.New("нет шагов для отмены")
	}
	if err != nil {
		return nil, err
	}

	if _, err := tx.Exec("DELETE FROM craft_expenses WHERE operation_id=?", opID); err != nil {
		return nil, err
	}
	if _, err := tx.Exec("DELETE FROM craft_steps WHERE operation_id=?", opID); err != nil {
		return nil, err
	}

	var curVer int
	var stateStr string
	err = tx.QueryRow(
		"SELECT version, state_json FROM craft_sessions WHERE id=?",
		sessionID,
	).Scan(&curVer, &stateStr)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	nextVer := curVer + 1
	if stateStr != "" {
		var body map[string]json.RawMessage
		if json.Unmarshal([]byte(stateStr), &body) == nil {
			body["item"] = json.RawMessage(beforeStr)
			if updatedBytes, mErr := json.Marshal(body); mErr == nil {
				_, _ = tx.Exec(
					"UPDATE craft_sessions SET version=?, state_json=?, updated_at=? WHERE id=?",
					nextVer, string(updatedBytes), time.Now().Unix(), sessionID,
				)
			}
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	steps, err := s.loadStepsLocked(sessionID)
	if err != nil {
		return nil, err
	}
	return &CraftUndoResult{
		Version: nextVer,
		Before:  json.RawMessage(beforeStr),
		Steps:   steps,
	}, nil
}
