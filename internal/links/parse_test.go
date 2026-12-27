package links

import (
	"strings"
	"testing"
)

func TestParse(t *testing.T) {
	party := Link{Kind: KindParty, Code: "ABC234"}
	for _, tc := range []struct {
		raw  string
		want Link
	}{
		{"peli://party/ABC234", party},
		{"peli://party/abc234/", party},
		{"PELI://Party/abc-234", party},
		{"peli://party/ABC%20234", party},
		{"https://nuvio.tv/party/ABC234", party},
		{"peli://title/movie/tt0133093", Link{Kind: KindTitle, Type: "movie", ID: "tt0133093"}},
		{"peli://title/series/tt0903747?video=tt0903747%3A1%3A2", Link{Kind: KindTitle, Type: "series", ID: "tt0903747", VideoID: "tt0903747:1:2"}},
		{"peli://title/anime/kitsu:7442?video=kitsu:7442:3", Link{Kind: KindTitle, Type: "anime", ID: "kitsu:7442", VideoID: "kitsu:7442:3"}},
		{"peli://title/other/a%2Fb%20c", Link{Kind: KindTitle, Type: "other", ID: "a/b c"}},
	} {
		got, ok := Parse(tc.raw)
		if !ok || got != tc.want {
			t.Errorf("Parse(%q) = %+v, %v; want %+v", tc.raw, got, ok, tc.want)
		}
	}
}

func TestParseRefuses(t *testing.T) {
	for _, raw := range []string{
		"",
		"peli://",
		"peli:party/ABC234",
		"peli://party",
		"peli://party/",
		"peli://party/ABC23",
		"peli://party/ABC2345",
		"peli://party/ABC10O", // characters codes never have
		"peli://party/ABC_234",
		"peli://party/ABC234/extra",
		"peli://party//ABC234",
		"peli://party/ABC234?join=now",
		"peli://party/ABC234#x",
		"peli://user@party/ABC234",
		"peli://party:80/ABC234",
		"peli://settings/reset",
		"http://nuvio.tv/party/ABC234",
		"https://evil.example/party/ABC234",
		"https://nuvio.tv.evil.example/party/ABC234",
		"https://nuvio.tv@evil.example/party/ABC234",
		"https://evil.example@nuvio.tv/party/ABC234",
		"https://nuvio.tv/title/movie/tt1",
		"file:///etc/passwd",
		"javascript://party/ABC234",
		"peli://title/movie",
		"peli://title/movie/..",
		"peli://title/../tt1",
		"peli://title/mo%20vie/tt1",
		"peli://title/movie/tt1%00",
		"peli://title/movie/tt1%0d%0aSet-Cookie",
		"peli://title/movie/tt1%E2%80%AE",
		"peli://title/movie/%ff",
		"peli://title/movie/tt1\n",
		"peli://title/movie/tt1?video=",
		"peli://title/movie/tt1?video=a&video=b",
		"peli://title/movie/tt1?video=a%00",
		"peli://title/movie/tt1?play=1",
		"peli://title/movie/" + strings.Repeat("a", maxID+1),
		"peli://title/" + strings.Repeat("a", maxType+1) + "/tt1",
		"peli://title/movie/tt1?video=" + strings.Repeat("a", maxURL),
	} {
		if got, ok := Parse(raw); ok {
			t.Errorf("Parse(%q) = %+v, want refused", raw, got)
		}
	}
}

func TestOpenLeavesOnlyKnownLinksPending(t *testing.T) {
	var s Service
	Open("peli://party/nope")
	if got := s.TakePending(); got != nil {
		t.Fatalf("an unknown link is pending: %+v", got)
	}
	Open("peli://party/abc234")
	Open("https://evil.example/") // doesn't displace the one waiting
	got := s.TakePending()
	if got == nil || got.Code != "ABC234" {
		t.Fatalf("pending = %+v", got)
	}
	if again := s.TakePending(); again != nil {
		t.Fatalf("taken twice: %+v", again)
	}
}
