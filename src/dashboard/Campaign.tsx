import { useEffect, useRef } from "react";
import {
  Milestone,
  Route,
  Check,
  ChevronLeft,
  ChevronRight,
  Signpost,
  Compass,
  Lightbulb,
  RotateCcw,
} from "lucide-react";
import { Heading, PanelTitle, useStored } from "./shared";
import { acts } from "./routes";
export function Campaign({ owner }: { owner: string }) {
  const [state, set, failed] = useStored("campaign:" + owner, {
    act: 0,
    full: false,
    step: 0,
    done: [] as string[],
  });
  const { act, step, full, done } = state;
  const key = (a: number, i: number) => a + "-" + i;
  const indices = (a: number, all = full) =>
    acts[a].map((_, i) => i).filter((i) => all || !acts[a][i][4]);
  const entries = indices(act);
  const pos = entries.indexOf(step);
  const [zone, goal, action, tip] = acts[act][step];
  const checked = done.includes(key(act, step));
  const target = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    target.current?.scrollIntoView({ block: "nearest" });
  }, [step, act, full]);
  function jump(a: number, all = full) {
    const steps = indices(a, all);
    set({
      ...state,
      act: a,
      full: all,
      step: steps.find((i) => !done.includes(key(a, i))) ?? steps[0],
    });
  }
  const next = entries[pos + 1];
  function complete() {
    const id = key(act, step);
    set({
      ...state,
      done: checked ? done.filter((v) => v !== id) : [...done, id],
      step: checked ? step : (next ?? step),
    });
  }
  return (
    <>
      <Heading title="Гайды по актам">
        <label className="btn flat">
          <Route size={18} />
          <select
            className="plain"
            aria-label="Маршрут"
            value={full ? "full" : "fast"}
            onChange={(e) => jump(act, e.target.value === "full")}
          >
            <option value="fast">Быстрый маршрут</option>
            <option value="full">С ответвлениями</option>
          </select>
        </label>
      </Heading>
      <div className="acts">
        {acts.map((_, i) => (
          <button
            key={i}
            className={"act " + (i === act ? "on" : "")}
            aria-pressed={i === act}
            onClick={() => jump(i)}
          >
            {i === act && <i className="diamond" />}Акт {i + 1}
          </button>
        ))}
      </div>
      <div className="guide">
        <section className="panel">
          <PanelTitle icon={Milestone} title="Маршрут">
            {entries.filter((i) => done.includes(key(act, i))).length} из{" "}
            {entries.length}
          </PanelTitle>
          <div className="steps">
            {entries.map((i, n) => {
              const selected = step === i,
                passed = done.includes(key(act, i));
              return (
                <button
                  key={i}
                  ref={selected ? target : null}
                  aria-current={selected ? "step" : undefined}
                  className={
                    "step plain " +
                    (selected ? "sel " : "") +
                    (passed ? "done" : "")
                  }
                  onClick={() => set({ ...state, step: i })}
                >
                  <span className="num">
                    {passed ? <Check size={16} /> : n + 1}
                  </span>
                  <span>
                    <strong className={selected ? "gold" : ""}>
                      {acts[act][i][0]}
                    </strong>
                    <span className="sub">{acts[act][i][1]}</span>
                  </span>
                  {selected && (
                    <ChevronRight size={18} className="right gold" />
                  )}
                </button>
              );
            })}
          </div>
        </section>
        <section className="panel detail">
          <div className="scene">
            <div className="label">
              Акт {act + 1}
              <i className="diamond" />
              Этап {pos + 1}
            </div>
            <h1>{zone}</h1>
          </div>
          <div className="route">
            <h2>{goal}</h2>
            <div className="rline">
              <Compass size={19} />
              {action}
            </div>
            <div className="rline">
              <Signpost size={19} />
              {next != null
                ? "Дальше · " + acts[act][next][0]
                : act === 5
                  ? "Конец кампании"
                  : "Дальше · Акт " + (act + 2)}
            </div>
            {tip && (
              <div className="hint">
                <div className="row gold">
                  <Lightbulb size={17} />
                  Как сэкономить время
                </div>
                {tip}
              </div>
            )}
            {failed && <p role="alert">Прогресс не сохранён на диске.</p>}
          </div>
          <div className="row routebtn">
            <button
              className="btn flat"
              disabled={pos === 0}
              onClick={() => set({ ...state, step: entries[pos - 1] })}
            >
              <ChevronLeft size={15} />
              Назад
            </button>
            <div className="grow" />
            <button
              className={"btn " + (checked ? "flat" : "main")}
              onClick={complete}
            >
              {checked ? (
                <>
                  <RotateCcw size={16} />
                  Снять отметку
                </>
              ) : (
                <>
                  <Check size={18} />
                  Завершить этап
                </>
              )}
            </button>
            {checked && (next != null || act < 5) && (
              <button
                className="btn main"
                onClick={() =>
                  next == null ? jump(act + 1) : set({ ...state, step: next })
                }
              >
                Далее
              </button>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
