// The dispatch controls and the status line's pieces that left the shell in the redesign: the off / live switch and the
// auto-merge chip now sit in Setup (the Settings page's header), the sentence and the heads-up are kept for the pages
// that want them.

import { type HomeSentence, HOME, link, type Overview as OverviewData } from "./api.ts";
import { useExplain } from "./Explain.tsx";
import { Button } from "./ui.tsx";

/** The header's auto-merge chip: it opens Settings, Roles, where it is turned off, and explains itself. */
export function AutoMergeChip() {
  const explain = useExplain("auto-merge");
  return (
    <a href={link("/settings/roles")} {...explain.props} className="explains flex-none rounded-[2px] border border-warning/40 px-1.5 text-11 text-warning no-underline hover:bg-raised" data-auto-merge>
      auto-merge
      {explain.nodes}
    </a>
  );
}

/** The status line's one sentence, Home's: a link to the inbox when it counts questions, in the warning colour when stalled. */
export function StatusSentence({ sentence }: { sentence: HomeSentence }) {
  if (sentence.kind === "questions")
    return (
      <a href="#/inbox" className="truncate text-signal no-underline" data-status-sentence={sentence.kind}>
        {sentence.text}
      </a>
    );
  return (
    <a href={HOME} className={`truncate no-underline ${sentence.kind === "stalled" ? "text-warning" : "text-muted"}`} data-status-sentence={sentence.kind}>
      {sentence.text}
    </a>
  );
}

/** The header's dispatch for the open project: the auto-merge label when on, the places at work, and the off / live switch, going live asked once below it. */
export function HeaderDispatch({ live, working, cap, autoMerge, confirm, wouldStart, prompts, onLive, onOff, onAsk, onNotYet }: { live: boolean; working: number; cap: number; autoMerge: boolean; confirm: boolean; wouldStart: number; prompts: "auto" | "ask" | null; onLive(): void; onOff(): void; onAsk(): void; onNotYet(): void }) {
  return (
    <section className="relative flex flex-none items-center gap-3" aria-label="dispatch" data-dispatch>
      {autoMerge && <AutoMergeChip />}
      <span className="text-12 text-muted max-md:hidden" title="agents at work / the project's cap">
        <span className={`mono font-semibold ${working >= cap ? "text-warning" : "text-text"}`}>{working}</span>/<span className="mono">{cap}</span> building
      </span>
      <div className="mode-switch" role="group" aria-label="mode">
        <span role="button" tabIndex={0} data-on={!live} onClick={onOff} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onOff()} title="off: nothing new starts; live runs finish">
          off
        </span>
        <span role="button" tabIndex={0} data-on={live} className={live ? "flow-bar" : undefined} onClick={() => (live ? undefined : onAsk())} onKeyDown={(e) => !live && (e.key === "Enter" || e.key === " ") && onAsk()} title="live: ready issues start">
          live
        </span>
      </div>
      {confirm && (
        <div className="absolute right-0 top-full z-30 mt-2 flex w-64 flex-col gap-2 rounded-[2px] border border-border bg-raised p-3 text-12 text-muted" data-confirm-live>
          <span>
            {wouldStart ? `${wouldStart} ${wouldStart === 1 ? "agent starts" : "agents start"} now` : "agents start as issues become ready"}, {prompts === "auto" ? "prompts off" : "prompts on"}
          </span>
          <div className="flex gap-2">
            <Button variant="primary" onClick={onLive}>
              go live
            </Button>
            <Button variant="ghost" onClick={onNotYet}>
              not yet
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** The heads-up bar above the status line, only while something stalled: the reason and where to look. */
export function HeadsUp({ sentence, projects }: { sentence: HomeSentence; projects: OverviewData["projects"] }) {
  if (sentence.kind !== "stalled") return null;
  const stalled = projects.find((r) => r.pulse.sentence.kind === "stalled");
  return (
    <div className="heads-up flex h-8 flex-none items-center gap-3 px-3 text-12" role="status" data-heads-up>
      <span className="label-caps text-warning">heads-up</span>
      <span className="min-w-0 truncate text-text">{sentence.text.replace(/^Stalled: /, "")}</span>
      <span className="flex-1" />
      {stalled && (
        <a href={link("/timeline", stalled.project)} className="flex-none text-12 text-warning no-underline hover:underline">
          timeline →
        </a>
      )}
    </div>
  );
}

