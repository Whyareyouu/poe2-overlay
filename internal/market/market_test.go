package market

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestBook(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch strings.TrimPrefix(r.URL.Path, "/api") {
		case "":
			fmt.Fprint(w, `[{"Value":"HC Temp","IsCurrent":true},{"Value":"Temp","IsCurrent":true},{"Value":"Standard"}]`)
		case "/Temp/ReferenceCurrencies", "/Standard/ReferenceCurrencies":
			fmt.Fprint(w, `[{"ApiId":"exalted","RelativePrice":1},{"ApiId":"divine","RelativePrice":300},{"ApiId":"chaos","RelativePrice":15}]`)
		case "/Temp/Items/Categories":
			fmt.Fprint(w, `{"CurrencyCategories":[{"ApiId":"a"}],"UniqueCategories":[{"ApiId":"u"}]}`)
		case "/Standard/Items/Categories":
			fmt.Fprint(w, `{"CurrencyCategories":[{"ApiId":"a"}],"UniqueCategories":[]}`)
		case "/Temp/Currencies/ByCategory", "/Standard/Currencies/ByCategory":
			fmt.Fprint(w, `{"Items":[{"Text":"Orb","CurrentPrice":0.5,"CurrentQuantity":100},{"Text":"Omen","CurrentPrice":12,"CurrentQuantity":5},{"Text":"Omen","CurrentPrice":15,"CurrentQuantity":40},{"Text":"Missing"}],"Pages":1}`)
		case "/Temp/Uniques/ByCategory":
			fmt.Fprint(w, `{"Items":[{"Name":"Hat","Text":"Hat Mask","Type":"Mask","CurrentPrice":20,"CurrentQuantity":40},{"Name":"Hat","Text":"Hat Runemastered Mask","Type":"Runemastered Mask","CurrentPrice":180,"CurrentQuantity":3},{"Name":"Ring","Text":"Ring Ruby","Type":"Ruby","CurrentPrice":5,"CurrentQuantity":10},{"Name":"Ring","Text":"Ring Topaz","Type":"Topaz","CurrentPrice":50,"CurrentQuantity":80}],"Pages":1}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	s, e := Open(":memory:")
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	s.api = server.URL + "/api"
	s.exchangeAPI = ""
	b, e := s.Refresh(t.Context(), "")
	if e != nil || b.Prices["Hat"] != 20 || b.Prices["Hat Runemastered Mask"] != 180 || b.Prices["Ring"] != 50 || b.Prices["Orb"] != .5 || b.Prices["Omen"] != 15 || b.League != "Temp" || b.Stale {
		t.Fatal(e, b)
	}
	if _, ok := b.Prices["Missing"]; ok {
		t.Fatal("missing price")
	}
	cached := s.Cached("Temp")
	if cached.UniqueCategories["Hat"] != "u" || cached.UniqueCategories["Hat Mask"] != "u" || cached.UniqueCategories["Orb"] != "" {
		t.Fatal("unexpected unique categories", cached.UniqueCategories)
	}
	if s.Cached("Other") != nil {
		t.Fatal("leaked league")
	}
	standard, err := s.Refresh(t.Context(), "Standard")
	if err != nil || standard.Prices["Orb"] != .5 || standard.Rates["divine"] != 300 || standard.Prices["Hat"] != 0 {
		t.Fatal("currency-only market", standard, err)
	}
	b.UniqueCategories = nil // Cache saved before categories were included.
	b.Updated = time.Now().Add(-time.Hour).Unix()
	if e := s.save("book/Temp", b); e != nil {
		t.Fatal(e)
	}
	server.Close()
	b, e = s.Refresh(t.Context(), "Temp")
	if e != nil || !b.Stale || b.Prices["Orb"] != .5 {
		t.Fatal(e, b)
	}
}
func TestLive(t *testing.T) {
	if os.Getenv("SCOUT_LIVE") != "1" {
		t.Skip()
	}
	s, e := Open(":memory:")
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	b, e := s.Refresh(ctx, "")
	if e != nil {
		t.Fatal(e)
	}
	t.Log(b.League, len(b.Prices), b.Rates, b.Prices["Headhunter"], b.Prices["Celestial Alloy"])
	if b.Prices["Headhunter"] == 0 || b.Prices["Divine Orb"] == 0 {
		t.Fatal("prices missing")
	}
	standard, err := s.Refresh(ctx, "Standard")
	if err != nil {
		t.Fatal(err)
	}
	t.Log(standard.League, len(standard.Prices), standard.Rates)
	if standard.League != "Standard" || standard.Prices["Divine Orb"] == 0 {
		t.Fatal("missing Standard rates")
	}
}

func TestExchangeMergeAndFallback(t *testing.T) {
	now := time.Unix(1766403600, 0) // aligned hour + grace
	h1 := ((now.Unix()-exchangeGraceSec)/exchangeHour)*exchangeHour - exchangeHour
	h2 := h1 - exchangeHour
	cxServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case fmt.Sprintf("/%d", h1):
			fmt.Fprintf(w, `{"next_change_id":%d,"markets":[
				{"league":"Temp","market_pair":["Metadata/Items/Currency/CurrencyModValues","Metadata/Items/Currency/CurrencyAddModToRare"],"volume_traded":{"Metadata/Items/Currency/CurrencyModValues":50,"Metadata/Items/Currency/CurrencyAddModToRare":12500}},
				{"league":"Temp","market_pair":["Metadata/Items/Currency/CurrencyRerollRare","Metadata/Items/Currency/CurrencyAddModToRare"],"volume_traded":{"Metadata/Items/Currency/CurrencyRerollRare":40,"Metadata/Items/Currency/CurrencyAddModToRare":480}},
				{"league":"Temp","market_pair":["Metadata/Items/Currency/CurrencyRemoveMod","Metadata/Items/Currency/CurrencyAddModToRare"],"volume_traded":{"Metadata/Items/Currency/CurrencyRemoveMod":5,"Metadata/Items/Currency/CurrencyAddModToRare":100}}
			]}`, h1+exchangeHour)
		case fmt.Sprintf("/%d", h2):
			fmt.Fprintf(w, `{"next_change_id":%d,"markets":[
				{"league":"Temp","market_pair":["Metadata/Items/Currency/CurrencyRemoveMod","Metadata/Items/Currency/CurrencyAddModToRare"],"volume_traded":{"Metadata/Items/Currency/CurrencyRemoveMod":35,"Metadata/Items/Currency/CurrencyAddModToRare":770}}
			]}`, h1)
		default:
			http.NotFound(w, r)
		}
	}))
	defer cxServer.Close()

	s, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.api = "http://127.0.0.1:1/unreachable"
	s.exchangeAPI = cxServer.URL + "/"
	s.nowFn = func() time.Time { return now }

	// Scout is unreachable -> should fall back to GGG Currency Exchange.
	b, err := s.Refresh(t.Context(), "")
	if err != nil {
		t.Fatal(err)
	}
	if b.ExchangeSource != "ggg" || b.League != "Temp" {
		t.Fatalf("unexpected fallback book: %+v", b)
	}
	if b.Rates["divine"] != 250 || b.Rates["chaos"] != 12 {
		t.Fatalf("unexpected rates: %+v", b.Rates)
	}
	if b.Prices["Orb of Annulment"] != 22 { // weighted median: 5@20 + 35@22 -> 22
		t.Fatalf("unexpected annul price: %v", b.Prices["Orb of Annulment"])
	}
	if b.ExchangePrices["CurrencyRemoveMod"].Volume != 40 {
		t.Fatalf("unexpected volume: %+v", b.ExchangePrices["CurrencyRemoveMod"])
	}
}
