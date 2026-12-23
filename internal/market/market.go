package market

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

const TTL = 15 * time.Minute

type Quote struct {
	Name, Type, Text string
	CurrentPrice     *float64
	CurrentQuantity  *float64
}
type Book struct {
	League           string
	Leagues          []string
	Rates            map[string]float64
	Prices           map[string]float64
	UniqueCategories map[string]string        `json:",omitempty"`
	ExchangePrices   map[string]ExchangeQuote `json:",omitempty"`
	ExchangeSource   string                   `json:",omitempty"`
	Updated          int64
	Stale            bool
}
type Store struct {
	db            *sql.DB
	api           string
	exchangeAPI   string
	client        http.Client
	lock          sync.Mutex
	retry         time.Time
	exchangeRetry time.Time
	nowFn         func() time.Time
}

func (s *Store) now() time.Time {
	if s.nowFn != nil {
		return s.nowFn()
	}
	return time.Now()
}

func Open(file string) (*Store, error) {
	db, err := sql.Open("sqlite", file)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec("CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, ts INTEGER NOT NULL, data BLOB NOT NULL)")
	if err != nil {
		db.Close()
		return nil, err
	}
	store := &Store{
		db:          db,
		api:         "https://api.poe2scout.com/poe2/Leagues",
		exchangeAPI: exchangeURL,
		client:      http.Client{Timeout: 12 * time.Second},
	}
	if err = store.migrateCraft(); err != nil {
		db.Close()
		return nil, err
	}
	if err = store.migrateBuild(); err != nil {
		db.Close()
		return nil, err
	}
	return store, nil
}
func (s *Store) Close() { s.db.Close() }
func (s *Store) get(ctx context.Context, endpoint string, dest any) error {
	if time.Now().Before(s.retry) {
		return errors.New("Scout: повторите позже")
	}
	req, err := http.NewRequestWithContext(ctx, "GET", s.api+endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "WraeclastLens/0.1")
	res, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == 429 {
		sec, _ := strconv.Atoi(res.Header.Get("Retry-After"))
		s.retry = time.Now().Add(time.Duration(max(60, sec)) * time.Second)
	}
	if res.StatusCode != 200 {
		return fmt.Errorf("Scout: %s", res.Status)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(dest)
}
func (s *Store) load(key string, v any) int64 {
	var raw []byte
	var ts int64
	if s.db.QueryRow("SELECT ts,data FROM cache WHERE key=?", key).Scan(&ts, &raw) == nil && json.Unmarshal(raw, v) == nil {
		return ts
	}
	return 0
}
func (s *Store) save(key string, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = s.db.Exec("INSERT OR REPLACE INTO cache VALUES(?,?,?)", key, time.Now().Unix(), raw)
	return err
}

type league struct {
	Value     string
	IsCurrent bool
}
type category struct{ ApiID string }
type categories struct{ CurrencyCategories, UniqueCategories []category }
type rate struct {
	ApiID         string
	RelativePrice float64
}

func (s *Store) Cached(name string) *Book {
	var b Book
	if s.load("book/"+name, &b) == 0 {
		return nil
	}
	b.Stale = time.Since(time.Unix(b.Updated, 0)) >= TTL
	return &b
}
func (s *Store) Refresh(ctx context.Context, selected string) (*Book, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	if b := s.Cached(selected); b != nil && !b.Stale {
		return b, nil
	}
	b, err := s.fetch(ctx, selected)
	if err != nil {
		// Fallback to GGG Currency Exchange if Scout is unavailable.
		if cx, cxErr := s.fetchExchange(ctx, selected); cxErr == nil && cx != nil && cx.Rates["divine"] > 0 && cx.Rates["chaos"] > 0 {
			fb := &Book{
				League:           cx.League,
				Leagues:          cx.Leagues,
				Rates:            cx.Rates,
				Prices:           map[string]float64{},
				UniqueCategories: map[string]string{},
				ExchangeSource:   "ggg",
				Updated:          cx.Updated,
			}
			applyExchangeToBook(fb, cx)
			_ = s.save("book/"+fb.League, fb)
			if selected == "" {
				_ = s.save("book/", fb)
			}
			return fb, nil
		}
		if cached := s.Cached(selected); cached != nil {
			cached.Stale = true
			return cached, nil
		}
		return nil, err
	}
	if cx, cxErr := s.fetchExchange(ctx, b.League); cxErr == nil && cx != nil {
		applyExchangeToBook(b, cx)
	} else {
		b.ExchangeSource = "scout"
	}
	if err = s.save("book/"+b.League, b); err != nil {
		return nil, err
	}
	if selected == "" {
		err = s.save("book/", b)
	}
	return b, err
}
func (s *Store) fetch(ctx context.Context, selected string) (*Book, error) {
	var leagues []league
	if err := s.get(ctx, "", &leagues); err != nil {
		return nil, err
	}
	b := &Book{
		Rates:            map[string]float64{},
		Prices:           map[string]float64{},
		UniqueCategories: map[string]string{},
	}
	for _, l := range leagues {
		b.Leagues = append(b.Leagues, l.Value)
		if l.Value == selected || selected == "" && l.IsCurrent && !strings.HasPrefix(l.Value, "HC ") {
			b.League = l.Value
		}
	}
	if b.League == "" {
		return nil, errors.New("лига недоступна в Scout")
	}
	path := "/" + url.PathEscape(b.League)
	var rates []rate
	if err := s.get(ctx, path+"/ReferenceCurrencies", &rates); err != nil {
		return nil, err
	}
	for _, r := range rates {
		if r.RelativePrice > 0 {
			b.Rates[r.ApiID] = r.RelativePrice
		}
	}
	for _, id := range []string{"exalted", "chaos", "divine"} {
		if b.Rates[id] <= 0 {
			return nil, errors.New("неполный курс Scout")
		}
	}
	for id, n := range map[string]string{"exalted": "Exalted Orb", "chaos": "Chaos Orb", "divine": "Divine Orb"} {
		b.Prices[n] = b.Rates[id] / b.Rates["exalted"]
	}
	var cats categories
	if err := s.get(ctx, path+"/Items/Categories", &cats); err != nil {
		return nil, err
	}
	// Scout can publish currency prices without a unique market (e.g. Standard).
	if len(cats.CurrencyCategories) == 0 && len(cats.UniqueCategories) == 0 {
		return nil, errors.New("пустой справочник Scout")
	}
	ambiguous := map[string]bool{}
	type uniquePick struct {
		plain bool
		qty   float64
		price float64
		cat   string
	}
	uniqueBase := map[string]uniquePick{}
	currencyQty := map[string]float64{}
	isPlainBase := func(base string) bool {
		return !strings.HasPrefix(base, "Runemastered ") && !strings.HasPrefix(base, "Runeforged ")
	}
	for _, group := range []struct {
		name string
		cats []category
	}{{"Currencies", cats.CurrencyCategories}, {"Uniques", cats.UniqueCategories}} {
		for _, cat := range group.cats {
			for i := 1; ; i++ {
				var page struct {
					Items []Quote
					Pages int
				}
				route := fmt.Sprintf("%s/%s/ByCategory?category=%s&page=%d&perPage=100&referenceCurrency=exalted&dataPoints=7", path, group.name, url.QueryEscape(cat.ApiID), i)
				if err := s.get(ctx, route, &page); err != nil {
					return nil, fmt.Errorf("%s: %w", cat.ApiID, err)
				}
				for _, item := range page.Items {
					if item.CurrentPrice == nil || *item.CurrentPrice <= 0 || item.CurrentQuantity != nil && *item.CurrentQuantity <= 0 {
						continue
					}
					if group.name == "Uniques" {
						// Keep exact full variant key (Text / Name + Type) distinct for Alt+E base-specific lookup.
						fullKeys := []string{item.Text}
						if item.Name != "" && item.Type != "" {
							combined := item.Name + " " + item.Type
							if combined != item.Text {
								fullKeys = append(fullKeys, combined)
							}
						}
						for _, fk := range fullKeys {
							if fk == "" || fk == item.Name || ambiguous[fk] {
								continue
							}
							if old, ok := b.Prices[fk]; ok && old != *item.CurrentPrice {
								delete(b.Prices, fk)
								delete(b.UniqueCategories, fk)
								ambiguous[fk] = true
								continue
							}
							b.Prices[fk] = *item.CurrentPrice
							if previous, ok := b.UniqueCategories[fk]; ok && previous != cat.ApiID {
								b.UniqueCategories[fk] = ""
							} else {
								b.UniqueCategories[fk] = cat.ApiID
							}
						}
						// For the bare unique Name (used by Alt+R visual scan and Alt+E fallback), prefer
						// plain non-Runemastered/Runeforged bases and pick the most liquid variant instead of
						// deleting the price on variant collision.
						if item.Name != "" {
							qty := 0.0
							if item.CurrentQuantity != nil {
								qty = *item.CurrentQuantity
							}
							cand := uniquePick{
								plain: isPlainBase(item.Type) && isPlainBase(item.Text),
								qty:   qty,
								price: *item.CurrentPrice,
								cat:   cat.ApiID,
							}
							if prev, ok := uniqueBase[item.Name]; !ok || (cand.plain && !prev.plain) || (cand.plain == prev.plain && cand.qty > prev.qty) {
								uniqueBase[item.Name] = cand
							}
						}
						continue
					}
					qty := 0.0
					if item.CurrentQuantity != nil {
						qty = *item.CurrentQuantity
					}
					for _, n := range []string{item.Text, item.Name} {
						if n == "" {
							continue
						}
						if _, ok := b.Prices[n]; ok {
							if n == "Exalted Orb" || n == "Chaos Orb" || n == "Divine Orb" {
								continue
							}
							// Keep the more liquid listing when a currency appears across categories
							// instead of dropping the quote completely.
							if prevQty, hasQty := currencyQty[n]; !hasQty || qty > prevQty {
								b.Prices[n] = *item.CurrentPrice
								currencyQty[n] = qty
							}
							continue
						}
						b.Prices[n] = *item.CurrentPrice
						currencyQty[n] = qty
					}
				}
				if i >= page.Pages {
					break
				}
				if i >= 50 {
					return nil, errors.New("неверная пагинация Scout")
				}
			}
		}
	}
	for name, pick := range uniqueBase {
		if _, exists := b.Prices[name]; exists {
			continue
		}
		b.Prices[name] = pick.price
		b.UniqueCategories[name] = pick.cat
	}
	if len(b.Prices) <= 3 {
		return nil, errors.New("цены не получены")
	}
	b.Updated = time.Now().Unix()
	return b, nil
}

type Estimate struct {
	Value, Low float64
	High       *float64
	Count      int
	Median     *float64
	AsOf       string
}

var predictions struct {
	sync.Mutex
	retry  time.Time
	recent []time.Time
}

func Predict(ctx context.Context, key, text, league string) (Estimate, error) {
	var result Estimate
	if key == "" || league == "" || !strings.Contains(text, "Rarity: Rare") || !strings.HasPrefix(text, "Item Class:") {
		return result, errors.New("нет данных для прогноза")
	}
	predictions.Lock()
	defer predictions.Unlock()
	now := time.Now()
	for len(predictions.recent) > 0 && now.Sub(predictions.recent[0]) >= time.Minute {
		predictions.recent = predictions.recent[1:]
	}
	if len(predictions.recent) >= 30 || now.Before(predictions.retry) || ctx.Err() != nil {
		return result, errors.New("Лимит StashSage. Повторите позже")
	}
	predictions.recent = append(predictions.recent, now)
	body, _ := json.Marshal(map[string]string{"item_text": text, "league": league, "source": "wraeclast-lens"})
	req, err := http.NewRequestWithContext(ctx, "POST", "https://stashsage-serve.fly.dev/predict", bytes.NewReader(body))
	if err != nil {
		return result, err
	}
	req.Header.Set("X-API-Key", key)
	req.Header.Set("Content-Type", "application/json")
	client := http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return result, errors.New("StashSage недоступен")
	}
	defer res.Body.Close()
	if res.StatusCode == 429 {
		seconds, _ := strconv.Atoi(res.Header.Get("Retry-After"))
		predictions.retry = time.Now().Add(time.Duration(max(seconds, 60)) * time.Second)
	}
	if res.StatusCode != 200 {
		return result, fmt.Errorf("StashSage: %s", res.Status)
	}
	var v struct {
		Xgb struct {
			Predictions struct{ Xgb float64 }
			Low         float64  `json:"bucket_low"`
			High        *float64 `json:"bucket_high"`
		}
		Knn struct {
			Summary struct {
				Count  int
				Median *float64
			}
		}
		Release struct {
			Date string `json:"training_data_as_of"`
		}
		League struct {
			Defaulted bool
			Label     string
		}
	}
	if json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&v) != nil || v.Xgb.Predictions.Xgb <= 0 || v.League.Defaulted || !strings.EqualFold(v.League.Label, league) {
		return result, errors.New("прогноз для лиги недоступен")
	}
	return Estimate{v.Xgb.Predictions.Xgb, v.Xgb.Low, v.Xgb.High, v.Knn.Summary.Count, v.Knn.Summary.Median, v.Release.Date}, nil
}
