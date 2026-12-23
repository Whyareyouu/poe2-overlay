import type { TradeResult } from "../src/listings";
import type { tradeQuery } from "../src/item";
import {
  FETCH_SEED,
  SEARCH_SEED,
  askedWait,
  learnHeaders,
  loadPersistedLimits,
  othersSearching,
  readyAt,
  savePersistedLimits,
  spendSlot,
  type RateLimits,
} from "./trade-limits";

const api = "https://www.pathofexile.com/api/trade2/";
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9_-]{1,8192}={0,2}$/.test(id);

export class TradeClient {
  private cache = new Map<string, TradeResult>();
  private limits: { search: RateLimits; fetch: RateLimits };
  private persistPath?: string;
  private active?: AbortController;

  constructor(persistPath?: string) {
    this.persistPath = persistPath;
    this.limits = persistPath
      ? loadPersistedLimits(persistPath)
      : { search: SEARCH_SEED(), fetch: FETCH_SEED() };
  }

  private persist() {
    if (this.persistPath) savePersistedLimits(this.persistPath, this.limits);
  }

  cancel() {
    this.active?.abort();
  }

  private async request(
    kind: "search" | "fetch",
    path: string,
    cancelled: AbortSignal,
    body?: string,
  ) {
    const now = Date.now();
    const waitError = (until: number) => {
      const sec = Math.max(1, Math.ceil((until - Date.now()) / 1000));
      const shared = othersSearching(this.limits[kind], Date.now())
        ? " (общий лимит IP с браузером или другой программой)"
        : "";
      return Error(`Лимит Trade${shared}. Повторите через ${sec} с.`);
    };
    const nextReady = readyAt(this.limits[kind], now);
    if (nextReady > now) throw waitError(nextReady);

    this.limits[kind] = spendSlot(this.limits[kind], now);
    this.persist();

    // A slow search must not consume the timeout for fetching its listings.
    const signal = AbortSignal.any([cancelled, AbortSignal.timeout(12000)]);
    const res = await fetch(api + kind + "/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "User-Agent": "WraeclastLens/0.1",
        Accept: "application/json",
        ...(body && { "Content-Type": "application/json" }),
      },
      body,
      signal,
      redirect: "manual",
      credentials: "omit",
    }).catch(() => {
      if (signal.reason?.name === "TimeoutError")
        throw Error("Trade не ответил вовремя. Повторите поиск.");
      throw Error("Нет связи с Trade. Попробуйте позже.");
    });
    const h = res.headers;
    const after = Date.now();
    this.limits[kind] = learnHeaders(
      this.limits[kind],
      (name) => h.get(name),
      after,
    );
    if (res.status === 429) {
      const pause = askedWait(h.get("retry-after"), after) + 5000;
      this.limits[kind].until = Math.max(this.limits[kind].until, after + pause);
      this.persist();
      throw waitError(this.limits[kind].until);
    }
    this.persist();
    if (res.status === 400)
      throw Error("Trade отклонил фильтры. Уберите часть условий.");
    if (
      [401, 403].includes(res.status) ||
      h.get("content-type")?.includes("text/html")
    )
      throw Error(
        "Trade требует проверки. Откройте поиск в браузере кнопкой справа.",
      );
    if (!res.ok) throw Error("Trade недоступен (" + res.status + ").");
    const data = await res.json().catch(() => null);
    if (!Array.isArray(data?.result)) throw Error("Неизвестный ответ Trade.");
    return data;
  }

  async search(
    league: string,
    query: ReturnType<typeof tradeQuery>,
  ): Promise<TradeResult> {
    const body = JSON.stringify(query);
    if (!league || !query?.query || body.length > 32000)
      throw Error("Некорректный запрос Trade.");
    const key = league + "\n" + body;
    this.cancel();
    for (const [k, v] of this.cache)
      if (Date.now() - v.at >= 60000) this.cache.delete(k);
    const cached = this.cache.get(key);
    if (cached) return cached;
    this.active = new AbortController();
    const signal = this.active.signal;
    const found = await this.request(
      "search",
      "poe2/" + encodeURIComponent(league),
      signal,
      body,
    );
    const ids = found.result.filter((id: unknown) => id != null).slice(0, 10);
    if (!validId(found.id) || !ids.every(validId))
      throw Error("Некорректный ответ Trade.");
    const fetched = ids.length
      ? (
          await this.request(
            "fetch",
            ids.join(",") + "?query=" + found.id + "&realm=poe2",
            signal,
          )
        ).result
      : [];
    const result: TradeResult = {
      id: found.id,
      total:
        Number.isSafeInteger(found.total) && found.total >= 0
          ? found.total
          : undefined,
      listings: fetched.filter((entry: unknown) => entry != null),
      at: Date.now(),
    };
    this.cache.set(key, result);
    return result;
  }
}
