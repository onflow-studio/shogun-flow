// The owner's note to every agent: the standing text every new session of the project is told after
// shogun-flow's own notes, typed into every live session the moment it is set. One editor, used by
// Settings → Notes as a panel and by the Team page as one line above the feed.
import { useEffect, useRef, useState } from "react";
import { get, post, scoped } from "./api.ts";
import { Button } from "./ui.tsx";
import { MicButton } from "./MicButton.tsx";

type Sent = { notes: string; sent: number; skipped: number };

/** What the daemon answered on a note set: how many live sessions got it, how many were waiting on a prompt. */
export function sentLine(r: Pick<Sent, "sent" | "skipped">): string {
  const sessions = `${r.sent} live ${r.sent === 1 ? "session" : "sessions"}`;
  return `typed into ${sessions}${r.skipped ? `, ${r.skipped} skipped (waiting on a prompt)` : ""}; every new session is told`;
}

/** Reads the project's note; `save` sets it (typed into every live session), `clear` removes it. */
export function useNotes(project: string | null, tick: number) {
  const [notes, setNotes] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    get<{ notes: string }>(scoped("/notes", project))
      .then((r) => !gone && (setNotes(r.notes), setFailed(null)))
      .catch((e: Error) => !gone && setFailed(e.message));
    return () => void (gone = true);
  }, [project, tick]);
  const save = async (text: string): Promise<Sent> => {
    const r = await post<Sent>(scoped("/notes", project), { text });
    setNotes(r.notes);
    return r;
  };
  const clear = async (): Promise<void> => {
    await post<Sent>(scoped("/notes", project), { clear: true });
    setNotes("");
  };
  return { notes, failed, save, clear };
}

/**
 * The editor: a textarea with the note as it stands, `send to every agent` (primary) and `clear`.
 * `compact` is the Team page's one-line form: the textarea a single row, the buttons beside it.
 */
export function NotesEditor({ project, tick, compact = false, onError }: { project: string | null; tick: number; compact?: boolean; onError?(e: string): void }) {
  const { notes, failed, save, clear } = useNotes(project, tick);
  const [text, setText] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (notes !== null) setText(notes);
  }, [notes]);
  const dirty = notes !== null && text.trim() !== notes.trim();
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const r = await save(text.trim());
      setSaid(sentLine(r));
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const wipe = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await clear();
      setText("");
      setSaid("cleared: later sessions get no note");
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (failed && notes === null) return <div className="verbatim px-3 py-2 text-12 text-danger">could not read the note: {failed}</div>;
  return (
    <div className={compact ? "flex flex-wrap items-start gap-2 px-3 py-2" : "flex flex-col gap-3 px-6 py-4 max-md:px-4"} data-notes>
      <textarea
        ref={field}
        className={`field h-auto resize-y py-1.5 ${compact ? "min-h-8 min-w-[240px] flex-1" : "min-h-24"}`}
        rows={compact ? 1 : 4}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
        }}
        placeholder="a note to every agent: typed into the live sessions now, told to every new one until cleared"
        aria-label="note to every agent"
        disabled={notes === null}
      />
      <MicButton field={field} value={text} onChange={setText} />
      <div className="flex flex-none items-center gap-2">
        <Button variant="primary" onClick={() => void send()} disabled={busy || !text.trim() || (!dirty && !compact)} title="type it into every live session now, and tell every new one">
          {busy ? "sending" : notes && !dirty ? "send again" : "send to every agent"}
        </Button>
        {!!notes && (
          <Button variant="ghost" onClick={() => void wipe()} disabled={busy}>
            clear
          </Button>
        )}
      </div>
      {said && (
        <div className={`text-12 text-muted ${compact ? "basis-full" : ""}`} role="status" data-notes-said>
          {said}
        </div>
      )}
    </div>
  );
}
