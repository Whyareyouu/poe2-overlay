import { useMemo, useState } from "react";
import { Gem, Search, Sparkles } from "lucide-react";
import type { BuildItem, PassiveTreeSet } from "../build/schema.mts";
import { PASSIVE_NODES, findClass } from "../build/catalog.mts";
import { Modal } from "./shared";

export function BuildTreeTab({
  tree,
  pointsUsed,
  pointsTotal,
  onToggleNode,
  onChangeAscendancy,
  onSetJewel,
}: {
  tree: PassiveTreeSet | null;
  pointsUsed: number;
  pointsTotal: number;
  onToggleNode: (nodeId: number) => void;
  onChangeAscendancy: (ascId: string) => void;
  onSetJewel: (nodeId: number, jewel: BuildItem | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [hovered, setHovered] = useState<number | null>(null);
  const [jewelSocketId, setJewelSocketId] = useState<number | null>(null);
  const [jewelName, setJewelName] = useState("Сапфировый самоцвет");
  const [jewelMods, setJewelMods] = useState(
    "+12 to Intelligence\n15% increased Spell Damage",
  );

  const allocated = useMemo(
    () => new Set(tree?.allocatedNodeIds ?? []),
    [tree],
  );

  if (!tree) {
    return (
      <div className="bh-panel">
        <p className="muted">
          Дерево не выбрано. Выберите существующее дерево или создайте новое в
          верхней панели.
        </p>
      </div>
    );
  }

  const cls = findClass(tree.classId);
  const visibleNodes = PASSIVE_NODES.filter(
    (n) =>
      n.kind !== "ascendancy" ||
      !tree.ascendancyId ||
      n.ascendancyId === tree.ascendancyId,
  );
  const nodeMap = new Map(visibleNodes.map((n) => [n.id, n]));
  const q = query.trim().toLowerCase();

  const edges: [number, number][] = [];
  const seenEdge = new Set<string>();
  for (const n of visibleNodes) {
    for (const nb of n.neighbors) {
      if (!nodeMap.has(nb)) continue;
      const key = n.id < nb ? `${n.id}-${nb}` : `${nb}-${n.id}`;
      if (!seenEdge.has(key)) {
        seenEdge.add(key);
        edges.push([n.id, nb]);
      }
    }
  }

  const hoveredNode = hovered != null ? nodeMap.get(hovered) : undefined;

  function openJewelModal(nodeId: number) {
    const existing = tree?.jewels[String(nodeId)];
    setJewelSocketId(nodeId);
    setJewelName(existing?.name ?? "Самоцвет");
    setJewelMods(
      existing
        ? existing.explicits.map((m) => m.text).join("\n")
        : "+15 to maximum Life\n12% increased Spell Damage",
    );
  }

  return (
    <div className="bh-panel">
      <div className="bh-row" style={{ justifyContent: "space-between" }}>
        <div className="bh-row">
          <span className="bh-badge">
            Класс: {cls.ruName}
          </span>
          <label className="small muted">Восхождение:</label>
          <select
            value={tree.ascendancyId}
            onChange={(e) => onChangeAscendancy(e.target.value)}
          >
            <option value="">Без восхождения</option>
            {cls.ascendancies.map((a) => (
              <option key={a.id} value={a.id}>
                {a.ruName} ({a.name})
              </option>
            ))}
          </select>
          <span className="bh-badge">
            Очки: {pointsUsed} / {pointsTotal}
          </span>
        </div>
        <div className="bh-row">
          <Search size={14} className="muted" />
          <input
            placeholder="Поиск узлов и статов…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      <div className="bh-tree-wrap">
        <svg className="bh-tree-svg" viewBox="60 20 680 570">
          {edges.map(([a, b]) => {
            const na = nodeMap.get(a)!;
            const nb = nodeMap.get(b)!;
            const active = allocated.has(a) && allocated.has(b);
            return (
              <line
                key={`${a}-${b}`}
                x1={na.x}
                y1={na.y}
                x2={nb.x}
                y2={nb.y}
                stroke={active ? "#e3b963" : "#3a352e"}
                strokeWidth={active ? 3 : 1.5}
              />
            );
          })}
          {visibleNodes.map((n) => {
            const isAlloc = allocated.has(n.id);
            const isMatch =
              q.length > 0 &&
              (n.name.toLowerCase().includes(q) ||
                n.stats.some((st) => st.toLowerCase().includes(q)));
            const r =
              n.kind === "keystone"
                ? 14
                : n.kind === "start" || n.kind === "notable" || n.kind === "ascendancy"
                  ? 11
                  : n.kind === "jewel"
                    ? 10
                    : 7;
            const hasJewel = n.kind === "jewel" && Boolean(tree.jewels[String(n.id)]);
            const fill =
              n.kind === "jewel"
                ? hasJewel
                  ? "#58c4d8"
                  : isAlloc
                    ? "#355d66"
                    : "#1d2426"
                : isAlloc
                  ? n.kind === "ascendancy"
                    ? "#c77dff"
                    : "#e3b963"
                  : "#22201d";
            const stroke = isMatch
              ? "#ff6b6b"
              : isAlloc
                ? "#fff1cc"
                : n.kind === "keystone"
                  ? "#9f875c"
                  : "#5a5348";
            return (
              <g
                key={n.id}
                className="bh-tree-node"
                onClick={() => onToggleNode(n.id)}
                onContextMenu={(e) => {
                  if (n.kind === "jewel") {
                    e.preventDefault();
                    openJewelModal(n.id);
                  }
                }}
                onMouseEnter={() => setHovered(n.id)}
                onMouseLeave={() => setHovered(null)}
              >
                <circle
                  cx={n.x}
                  cy={n.y}
                  r={r}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={isMatch ? 3 : 2}
                />
                {(n.kind === "start" || n.kind === "keystone" || n.kind === "jewel") && (
                  <text
                    x={n.x}
                    y={n.y + r + 12}
                    textAnchor="middle"
                    fontSize="10"
                    fill="#cfc3ad"
                  >
                    {n.name}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Hover info & Jewel sockets bar */}
      <div className="bh-row" style={{ justifyContent: "space-between" }}>
        <div className="small">
          {hoveredNode ? (
            <>
              <strong>{hoveredNode.name}</strong>
              {hoveredNode.stats.length > 0 && (
                <span className="muted"> — {hoveredNode.stats.join(" · ")}</span>
              )}
            </>
          ) : (
            <span className="muted">
              Нажмите на узел, чтобы распределить или вернуть очко. Самоцветы
              настраиваются кнопками ниже.
            </span>
          )}
        </div>
        <div className="bh-row">
          {PASSIVE_NODES.filter((n) => n.kind === "jewel").map((jNode) => {
            const installed = tree.jewels[String(jNode.id)];
            return (
              <button
                key={jNode.id}
                className="btn bh-btn-sm"
                onClick={() => openJewelModal(jNode.id)}
              >
                <Gem size={13} />
                {jNode.name.replace("Гнездо самоцвета ", "")}
                {installed ? `: ${installed.name}` : " (пусто)"}
              </button>
            );
          })}
        </div>
      </div>

      {jewelSocketId != null && (
        <Modal
          title="Самоцвет в гнезде дерева"
          close={() => setJewelSocketId(null)}
        >
          <div className="bh-field">
            <label>Название самоцвета</label>
            <input
              value={jewelName}
              onChange={(e) => setJewelName(e.target.value)}
            />
          </div>
          <div className="bh-field">
            <label>Свойства (по одному на строку)</label>
            <textarea
              rows={5}
              value={jewelMods}
              onChange={(e) => setJewelMods(e.target.value)}
            />
          </div>
          <div className="bh-row" style={{ justifyContent: "flex-end" }}>
            {tree.jewels[String(jewelSocketId)] && (
              <button
                className="btn"
                onClick={() => {
                  onSetJewel(jewelSocketId, null);
                  setJewelSocketId(null);
                }}
              >
                Вынуть самоцвет
              </button>
            )}
            <button
              className="btn main"
              onClick={() => {
                const lines = jewelMods
                  .split("\n")
                  .map((l) => l.trim())
                  .filter(Boolean);
                onSetJewel(jewelSocketId, {
                  id: `jewel-${jewelSocketId}-${Date.now()}`,
                  name: jewelName.trim() || "Самоцвет",
                  baseName: "Sapphire Jewel",
                  slotHint: "Jewel",
                  rarity: "Rare",
                  ilvl: 80,
                  quality: 0,
                  corrupted: false,
                  sockets: 0,
                  runes: [],
                  implicits: [],
                  explicits: lines.map((text) => ({ text, kind: "explicit" })),
                  enchants: [],
                  fractured: [],
                  properties: {},
                  requirements: {},
                  source: "constructor",
                });
                setJewelSocketId(null);
              }}
            >
              <Sparkles size={14} />
              Установить самоцвет
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
