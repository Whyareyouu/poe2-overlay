import { afterEach, expect, test, vi } from "vitest";
import { TradeClient } from "../electron/trade";
import { tradeQuery } from "../src/item";

afterEach(() => vi.unstubAllGlobals());
const query = tradeQuery([
  {
    group: "identity",
    label: "Robe",
    enabled: true,
    id: "type",
    option: "Vile Robe",
  },
]);

test("one search and one fetch for at most 10 offers, cached per league", async () => {
  const id = "H4sI" + "a".repeat(220);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        id,
        total: 80,
        result: [null, ...Array.from({ length: 15 }, (_, i) => String(i))],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ result: [null, { item: { ilvl: 81 } }] }),
    )
    .mockResolvedValueOnce(Response.json({ id, result: [] }));
  vi.stubGlobal("fetch", fetch);
  const client = new TradeClient();
  const data = await client.search("Trade League", query);
  expect(data.total).toBe(80);
  expect(data.listings).toHaveLength(1);
  expect(data.listings[0].item.ilvl).toBe(81);
  expect(await client.search("Trade League", query)).toEqual(data);
  expect(fetch.mock.calls[0][0]).toBe(
    "https://www.pathofexile.com/api/trade2/search/poe2/Trade%20League",
  );
  expect(fetch.mock.calls[0][1].body).toBe(JSON.stringify(query));
  expect(fetch.mock.calls[1][0]).toContain(
    "fetch/0,1,2,3,4,5,6,7,8,9?query=" + id + "&realm=poe2",
  );
  expect((await client.search("Standard", query)).listings).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(3);
});
test("HTML challenge is reported without a redirect", async () => {
  const fetch = vi.fn().mockResolvedValue(
    new Response("Just a moment", {
      headers: { "Content-Type": "text/html" },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(new TradeClient().search("Standard", query)).rejects.toThrow(
    "браузере",
  );
  expect(fetch).toHaveBeenCalledOnce();
});
test("each phase has a separate deadline but cancelling the search aborts both", async () => {
  const searchTimer = new AbortController();
  const fetchTimer = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(searchTimer.signal)
    .mockReturnValueOnce(fetchTimer.signal);
  const client = new TradeClient();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ id: "search", result: ["one"] }))
    .mockImplementationOnce(async (_, { signal }) => {
      searchTimer.abort();
      expect(signal.aborted).toBe(false);
      client.cancel();
      expect(signal.aborted).toBe(true);
      return Response.json({ result: [] });
    });
  vi.stubGlobal("fetch", fetch);
  try {
    await client.search("Standard", query);
    expect(timeout).toHaveBeenCalledTimes(2);
  } finally {
    timeout.mockRestore();
  }
});
test("Retry-After blocks repeated searches", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(null, { status: 429, headers: { "Retry-After": "120" } }),
    );
  vi.stubGlobal("fetch", fetch);
  const client = new TradeClient();
  for (let i = 0; i < 2; i++)
    await expect(client.search("Standard", query)).rejects.toThrow(
      "Лимит Trade",
    );
  expect(fetch).toHaveBeenCalledOnce();
});
test("honors the search limit from headers without blocking the fetch", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { id: "search", result: ["one"] },
        {
          headers: {
            "X-Rate-Limit-Rules": "Ip",
            "X-Rate-Limit-Ip": "5:10:60",
            "X-Rate-Limit-Ip-State": "4:10:0",
          },
        },
      ),
    )
    .mockResolvedValueOnce(Response.json({ result: [] }));
  vi.stubGlobal("fetch", fetch);
  const client = new TradeClient();
  await client.search("Standard", query);
  await expect(client.search("Other", query)).rejects.toThrow("Лимит Trade");
  expect(fetch).toHaveBeenCalledTimes(2);
});
