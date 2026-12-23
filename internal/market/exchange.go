package market

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	exchangeURL      = "https://web.poecdn.com/api/currency-exchange/poe2/"
	exchangeHour     = 3600
	exchangeLookback = 6
	exchangeEnough   = 30.0
	exchangeGraceSec = 300

	cxExalted = "CurrencyAddModToRare"
	cxDivine  = "CurrencyModValues"
	cxChaos   = "CurrencyRerollRare"
)

type ExchangeQuote struct {
	Price  float64
	Volume float64
	Hour   int64
}

type cxTrade struct {
	League string  `json:"l"`
	Item   string  `json:"i"`
	Quote  string  `json:"q"`
	Units  float64 `json:"n"`
	Paid   float64 `json:"p"`
}

type cxDigest struct {
	ID     int64     `json:"id"`
	Trades []cxTrade `json:"trades"`
}

type exchangeBook struct {
	League  string
	Leagues []string
	Rates   map[string]float64
	Quotes  map[string]ExchangeQuote
	Updated int64
}

var cxCanonicalNames = map[string]string{
	cxExalted:                      "Exalted Orb",
	cxChaos:                        "Chaos Orb",
	cxDivine:                       "Divine Orb",
	"CurrencyRemoveMod":            "Orb of Annulment",
	"CurrencyUpgradeToRare":        "Orb of Alchemy",
	"CurrencyUpgradeMagicToRare":   "Regal Orb",
	"CurrencyUpgradeToMagic":       "Orb of Transmutation",
	"CurrencyAddModToMagic":        "Orb of Augmentation",
	"CurrencyCorrupt":              "Vaal Orb",
	"CurrencyFracture":             "Fracturing Orb",
	"CurrencyUpgradeToUnique":      "Orb of Chance",
	"CurrencyAddEquipmentSocket":   "Artificer's Orb",
	"CurrencyGemQuality":           "Gemcutter's Prism",
	"CurrencyWeaponQuality":        "Blacksmith's Whetstone",
	"CurrencyArmourQuality":        "Armourer's Scrap",
	"CurrencyCasterQuality":        "Arcanist's Etcher",
	"CurrencyFlaskQuality":         "Glassblower's Bauble",
	"CurrencyDuplicate":            "Mirror of Kalandra",
	"CurrencyAddModToRareGreater":  "Greater Exalted Orb",
	"CurrencyAddModToRarePerfect":  "Perfect Exalted Orb",
	"CurrencyRerollRareGreater":    "Greater Chaos Orb",
	"CurrencyRerollRarePerfect":    "Perfect Chaos Orb",
	"CurrencyUpgradeMagicToRareGreater": "Greater Regal Orb",
	"CurrencyUpgradeMagicToRarePerfect": "Perfect Regal Orb",
	"CurrencyUpgradeToMagicGreater":     "Greater Orb of Transmutation",
	"CurrencyUpgradeToMagicPerfect":     "Perfect Orb of Transmutation",
	"CurrencyAddModToMagicGreater":      "Greater Orb of Augmentation",
	"CurrencyAddModToMagicPerfect":      "Perfect Orb of Augmentation",
}

func lastSegment(s string) string {
	if idx := strings.LastIndexByte(s, '/'); idx >= 0 {
		return s[idx+1:]
	}
	return s
}

func parseExchangeDigest(id int64, raw []byte) (*cxDigest, error) {
	var body struct {
		NextChangeID int64 `json:"next_change_id"`
		Markets      []struct {
			League       string             `json:"league"`
			MarketPair   []string           `json:"market_pair"`
			VolumeTraded map[string]float64 `json:"volume_traded"`
		} `json:"markets"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, err
	}
	if body.NextChangeID <= id {
		return nil, nil
	}
	quotes := map[string]bool{cxExalted: true, cxDivine: true, cxChaos: true}
	trades := make([]cxTrade, 0, len(body.Markets)*2)
	for _, m := range body.Markets {
		if len(m.MarketPair) != 2 {
			continue
		}
		a, b := m.MarketPair[0], m.MarketPair[1]
		va, vb := m.VolumeTraded[a], m.VolumeTraded[b]
		if va <= 0 || vb <= 0 {
			continue
		}
		x, y := lastSegment(a), lastSegment(b)
		if quotes[y] {
			trades = append(trades, cxTrade{League: m.League, Item: x, Quote: y, Units: va, Paid: vb})
		}
		if quotes[x] {
			trades = append(trades, cxTrade{League: m.League, Item: y, Quote: x, Units: vb, Paid: va})
		}
	}
	return &cxDigest{ID: id, Trades: trades}, nil
}

type cxSample struct {
	id    int64
	price float64
	units float64
}

func weightedMedian(samples []cxSample) (ExchangeQuote, bool) {
	if len(samples) == 0 {
		return ExchangeQuote{}, false
	}
	sort.Slice(samples, func(i, j int) bool { return samples[i].id > samples[j].id })
	used := make([]cxSample, 0, len(samples))
	units := 0.0
	var hour int64 = 1<<62 - 1
	var newest int64
	for _, s := range samples {
		if s.id < hour && units >= exchangeEnough {
			break
		}
		hour = s.id
		units += s.units
		used = append(used, s)
		if newest == 0 {
			newest = s.id + exchangeHour
		}
	}
	if units <= 0 {
		return ExchangeQuote{}, false
	}
	sort.Slice(used, func(i, j int) bool { return used[i].price < used[j].price })
	left := units / 2
	for _, s := range used {
		left -= s.units
		if left <= 0 {
			return ExchangeQuote{Price: s.price, Volume: units, Hour: newest}, true
		}
	}
	last := used[len(used)-1]
	return ExchangeQuote{Price: last.price, Volume: units, Hour: newest}, true
}

func buildExchangeBook(digests []cxDigest, selected string) *exchangeBook {
	if len(digests) == 0 {
		return nil
	}
	counts := map[string]int{}
	for _, d := range digests {
		for _, t := range d.Trades {
			if strings.Contains(t.League, "(PL") {
				continue
			}
			counts[t.League]++
		}
	}
	leagues := make([]string, 0, len(counts))
	for l := range counts {
		leagues = append(leagues, l)
	}
	sort.Slice(leagues, func(i, j int) bool {
		if counts[leagues[i]] != counts[leagues[j]] {
			return counts[leagues[i]] > counts[leagues[j]]
		}
		return leagues[i] < leagues[j]
	})
	league := selected
	if league == "" {
		for _, l := range leagues {
			if !strings.HasPrefix(l, "HC ") && !strings.HasPrefix(l, "Hardcore") {
				league = l
				break
			}
		}
		if league == "" && len(leagues) > 0 {
			league = leagues[0]
		}
	}
	if league == "" {
		return nil
	}

	type rawObs struct {
		id    int64
		quote string
		units float64
		paid  float64
	}
	byItem := map[string][]rawObs{}
	var newest int64
	for _, d := range digests {
		if d.ID+exchangeHour > newest {
			newest = d.ID + exchangeHour
		}
		for _, t := range d.Trades {
			if !strings.EqualFold(t.League, league) {
				continue
			}
			byItem[t.Item] = append(byItem[t.Item], rawObs{
				id:    d.ID,
				quote: t.Quote,
				units: t.Units,
				paid:  t.Paid,
			})
		}
	}
	if len(byItem) == 0 {
		return nil
	}

	rateFor := func(item string, quoteRates map[string]float64) (ExchangeQuote, bool) {
		obs := byItem[item]
		samples := make([]cxSample, 0, len(obs))
		for _, o := range obs {
			qr := quoteRates[o.quote]
			if qr <= 0 || o.units <= 0 {
				continue
			}
			samples = append(samples, cxSample{
				id:    o.id,
				price: (o.paid / o.units) * qr,
				units: o.units,
			})
		}
		return weightedMedian(samples)
	}

	quoteRates := map[string]float64{cxExalted: 1}
	for _, q := range []string{cxDivine, cxChaos} {
		if r, ok := rateFor(q, quoteRates); ok && r.Price > 0 {
			quoteRates[q] = r.Price
		}
	}
	quotes := map[string]ExchangeQuote{
		cxExalted: {Price: 1, Volume: exchangeEnough, Hour: newest},
	}
	for item := range byItem {
		if item == cxExalted {
			continue
		}
		if r, ok := rateFor(item, quoteRates); ok && r.Price > 0 {
			quotes[item] = r
		}
	}
	if q, ok := quotes[cxDivine]; ok && quoteRates[cxDivine] > 0 {
		q.Price = quoteRates[cxDivine]
		quotes[cxDivine] = q
	}
	rates := map[string]float64{"exalted": 1}
	if quoteRates[cxDivine] > 0 {
		rates["divine"] = quoteRates[cxDivine]
	}
	if quoteRates[cxChaos] > 0 {
		rates["chaos"] = quoteRates[cxChaos]
	}
	return &exchangeBook{
		League:  league,
		Leagues: leagues,
		Rates:   rates,
		Quotes:  quotes,
		Updated: newest,
	}
}

func (s *Store) fetchExchangeHour(ctx context.Context, id int64) (*cxDigest, error) {
	key := fmt.Sprintf("cx/%d", id)
	var cached cxDigest
	if s.load(key, &cached) != 0 && cached.ID == id {
		return &cached, nil
	}
	if s.exchangeAPI == "" {
		return nil, errors.New("exchange disabled")
	}
	if time.Now().Before(s.exchangeRetry) {
		return nil, errors.New("exchange rate limited")
	}
	req, err := http.NewRequestWithContext(ctx, "GET", s.exchangeAPI+strconv.FormatInt(id, 10), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "WraeclastLens/0.1")
	res, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return nil, nil
	}
	if res.StatusCode == http.StatusTooManyRequests {
		sec, _ := strconv.Atoi(res.Header.Get("Retry-After"))
		s.exchangeRetry = time.Now().Add(time.Duration(max(60, sec)) * time.Second)
		return nil, fmt.Errorf("exchange: %s", res.Status)
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("exchange: %s", res.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 20<<20))
	if err != nil {
		return nil, err
	}
	d, err := parseExchangeDigest(id, raw)
	if err != nil || d == nil {
		return nil, err
	}
	_ = s.save(key, d)
	return d, nil
}

func (s *Store) fetchExchange(ctx context.Context, selected string) (*exchangeBook, error) {
	if s.exchangeAPI == "" {
		return nil, errors.New("exchange disabled")
	}
	now := s.now()
	lastClosed := ((now.Unix() - exchangeGraceSec) / exchangeHour)*exchangeHour - exchangeHour
	digests := make([]cxDigest, 0, exchangeLookback)
	misses := 0
	for i := int64(0); i < exchangeLookback && misses < 2; i++ {
		id := lastClosed - i*exchangeHour
		d, err := s.fetchExchangeHour(ctx, id)
		if err != nil {
			misses++
			continue
		}
		if d == nil {
			if i > 0 {
				misses++
			}
			continue
		}
		digests = append(digests, *d)
	}
	book := buildExchangeBook(digests, selected)
	if book == nil {
		return nil, errors.New("данные GGG Currency Exchange недоступны")
	}
	return book, nil
}

func applyExchangeToBook(b *Book, cx *exchangeBook) {
	if b == nil || cx == nil {
		return
	}
	if b.ExchangePrices == nil {
		b.ExchangePrices = map[string]ExchangeQuote{}
	}
	for id, q := range cx.Quotes {
		b.ExchangePrices[id] = q
		if name, ok := cxCanonicalNames[id]; ok {
			// Prefer GGG real-trade exchange price when volume is healthy,
			// or fill in missing currencies that Scout didn't return.
			if q.Volume >= exchangeEnough || b.Prices[name] <= 0 {
				b.Prices[name] = q.Price
			}
		}
	}
	// If Scout missed rates or was unavailable, fill from GGG Currency Exchange.
	for _, k := range []string{"exalted", "chaos", "divine"} {
		if b.Rates[k] <= 0 && cx.Rates[k] > 0 {
			b.Rates[k] = cx.Rates[k]
		}
	}
	if b.ExchangeSource == "" {
		b.ExchangeSource = "ggg+scout"
	}
}
