import type { ProgressEvent, Seat } from "../orchestrator/orchestrator.js";

const NAMES: Record<string, string> = { claude: "Claude", gemini: "Gemini", gpt: "GPT" };

/** Plain-text live progress for the terminal. */
export function createProgressPrinter(write: (line: string) => void = (l) => console.log(l)) {
  const started = Date.now();
  let seats: Seat[] = [];
  const t = () => {
    const s = Math.round((Date.now() - started) / 1000);
    return `[${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}]`;
  };
  const who = (id: string) => {
    if (id === "moderator") return "Модератор";
    const s = seats.find((x) => x.id === id);
    return s ? `${s.label} · ${s.role.title} (${NAMES[s.provider]})` : id;
  };
  return (e: ProgressEvent) => {
    switch (e.type) {
      case "starting":
        seats = e.seats;
        write(`${t()} Учасники: ${e.seats.map((s) => `${s.label} ${s.role.title} (${NAMES[s.provider]}${s.model ? `/${s.model}` : ""})`).join(", ")}; модератор: ${NAMES[e.moderator.provider]}`);
        break;
      case "agent_started":
        if (!e.ok) write(`${t()} ✗ ${who(e.seat)} не запустився: ${e.error}`);
        break;
      case "research_start":
        write(`\n${t()} ── Deep Research: ${e.seats.map(who).join(", ")} ──`);
        break;
      case "researched":
        write(e.ok ? `${t()} ✓ ${who(e.seat)}: досьє, джерел ${e.sources.length}${e.summary ? `. ${e.summary.replace(/\s+/g, " ").slice(0, 160)}` : ""}` : `${t()} ! ${who(e.seat)}: без досьє (${e.error ?? "помилка"})`);
        break;
      case "round_start":
        write(`\n${t()} ── ${e.round === 0 ? "Раунд 0: незалежні позиції" : `Раунд критики ${e.round}`} ──`);
        break;
      case "thinking":
        write(`${t()} … ${who(e.seat)} думає`);
        break;
      case "tool":
        write(`${t()}   ${who(e.seat)}: ${e.title}`);
        break;
      case "answered":
        write(`${t()} ✓ ${who(e.seat)}${e.confidence !== undefined ? ` [впевненість ${e.confidence}]` : ""}: ${e.thesis.replace(/\s+/g, " ").slice(0, 160)}`);
        break;
      case "retry":
        write(`${t()} ↻ ${who(e.seat)}: повтор ${e.attempt}${e.delayMs ? ` через ${Math.round(e.delayMs / 1000)} с` : ""} (${e.reason.slice(0, 120)})`);
        break;
      case "dropped":
        write(`${t()} ✗ ${who(e.seat)} вибуває: ${e.reason.slice(0, 160)}`);
        break;
      case "model_replaced":
        write(`${t()} ⇄ ${who(e.seat)}: далі ${NAMES[e.to.provider]}${e.to.model ? `/${e.to.model}` : ""}`);
        break;
      case "moderator_check":
        write(`${t()} Модератор: ${e.continue ? "продовжуємо" : "зупиняємо дискусію"}. ${e.reason}`);
        break;
      case "title":
        write(`${t()} Назва: ${e.text}`);
        break;
      case "synthesis_start":
        write(`\n${t()} Модератор (${NAMES[e.moderator]}) пише підсумок…`);
        break;
      case "user_note":
        write(`${t()} ${e.to === "moderator" ? "Уточнення передано модератору." : "Ваше уточнення передано учасникам."}`);
        break;
      case "stopped":
        write(`\n${t()} ■ Зупинено${e.summarize ? ": модератор підсумує вже наявні відповіді" : ""}.`);
        break;
      case "report":
      case "done":
        break;
    }
  };
}
