// The project's goal: one paragraph the owner writes, which the product manager reads the backlog
// against. Shown and edited in place on What's next, on Planning's bar and in Settings → Dispatch.
import { useEffect, useRef, useState } from "react";
import { post, scoped } from "./api.ts";
import { Button } from "./ui.tsx";
import { MicButton } from "./MicButton.tsx";

export function GoalEditor({ project, goal, compact = false, labelled = true, empty = "no goal yet: the product manager reads the backlog against it", onError }: { project: string; goal: string; compact?: boolean; labelled?: boolean; empty?: string; onError(e: string): void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(goal);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) setText(goal);
  }, [goal, editing]);
  const save = () => {
    setBusy(true);
    post(scoped("/goal", project), { goal: text })
      .then(() => setEditing(false))
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };
  if (editing) {
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-2" data-goal-editor>
        <textarea ref={field} className="field min-h-20 w-full resize-y text-13" value={text} onChange={(e) => setText(e.target.value)} placeholder="what this project is for this month: the product manager reads the backlog against it" aria-label="the project's goal" autoFocus />
        <MicButton field={field} value={text} onChange={setText} />
        <div className="flex items-center gap-2">
          <Button disabled={busy} onClick={save}>
            {busy ? "saving…" : "save"}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
            cancel
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className={`flex min-w-0 flex-1 items-baseline gap-2 ${compact ? "text-12" : "text-13"}`} data-goal>
      {labelled && <span className="flex-none text-muted">goal</span>}
      <span className={`verbatim min-w-0 flex-1 ${compact ? "truncate" : "whitespace-pre-wrap"} ${goal ? "text-text" : "text-muted"}`} title={goal || undefined}>
        {goal || empty}
      </span>
      <button type="button" className="flex-none text-12 text-accent hover:underline" onClick={() => setEditing(true)}>
        {goal ? "edit" : "write it"}
      </button>
    </div>
  );
}

/**
 * The goal the product manager suggests while the project has none: its words and one button that
 * saves them as the goal (`POST /goal`, which drops the suggestion too), then `onUsed` to read again.
 * `plan` sits in the Plan view's thread under the briefing; `bar` under Planning's goal editor.
 */
export function GoalSuggestion({ project, text, variant, onUsed, onError }: { project: string; text: string; variant: "plan" | "bar"; onUsed?(): void; onError(e: string): void }) {
  const [busy, setBusy] = useState(false);
  const use = () => {
    setBusy(true);
    post(scoped("/goal", project), { goal: text })
      .then(() => onUsed?.())
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };
  const words = (
    <>
      No goal yet — I'd aim for:{" "}
      <span className="verbatim text-text" data-goal-suggestion-text>
        {text}
      </span>
    </>
  );
  if (variant === "plan") {
    return (
      <div className="plan-goal" data-goal-suggestion>
        <p>{words}</p>
        <button type="button" className="plan-continue" disabled={busy} onClick={use} data-use-goal>
          {busy ? "saving…" : "Use this goal"}
        </button>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-2 text-12 text-muted" data-goal-suggestion>
      <span className="min-w-0 flex-1">{words}</span>
      <Button disabled={busy} onClick={use} data-use-goal>
        {busy ? "saving…" : "Use this goal"}
      </Button>
    </div>
  );
}
