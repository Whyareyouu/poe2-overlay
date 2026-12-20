import type { TradeResult } from "../src/listings";
import type { tradeQuery } from "../src/item";

const api = "https://www.pathofexile.com/api/trade2/";
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9_-]{1,8192}={0,2}$/.test(id);

export class TradeClient {
  private cache = new Map<string, TradeResult>();
  private blocked = { search: 0, fetch: 0 };
  private recent: number[] = [];
  private active?: AbortController;

  cancel() {
    this.active?.abort();
  }

  private async request(
    kind: "search" | "fetch",
    path: string,
    cancelled: AbortSignal,
    body?: string,
  ) {
    const wait = () =>
      Error(
        "Лимит Trade. Повторите через " +
          Math.max(1, Math.ceil((this.blocked[kind] - Date.now()) / 1000)) +
          " с.",
      );
    if (this.blocked[kind] > Date.now()) throw wait();
    if (kind === "search") {
      const now = Date.now();
      this.recent = this.recent.filter((t) => now - t < 300000);
      for (const [limit, ms] of [
        [4, 10000],
        [14, 60000],
        [28, 300000],
      ]) {
        const until = (this.recent.at(-limit) ?? 0) + ms;
        if (until > now) {
          this.blocked.search = until;
          throw wait();
        }
      }
      this.recent.push(now);
    }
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
    for (const rule of (h.get("X-Rate-Limit-Rules") || "").split(",")) {
      if (!rule.trim()) continue;
      const name = "X-Rate-Limit-" + rule.trim();
      const limits = h.get(name)?.split(",") ?? [];
      h.get(name + "-State")
        ?.split(",")
        .forEach((state, i) => {
          const [used, seconds, penalty] = state.split(":").map(Number);
          const limit = Number(limits[i]?.split(":")[0]);
          const delay = penalty || (used >= limit - 1 ? seconds : 0);
          if (delay > 0)
            this.blocked[kind] = Math.max(
              this.blocked[kind],
              Date.now() + delay * 1000,
            );
        });
    }
    if (res.status === 429) {
      this.blocked[kind] = Math.max(
        this.blocked[kind],
        Date.now() + (Number(h.get("retry-after")) || 60) * 1000,
      );
      throw wait();
    }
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
