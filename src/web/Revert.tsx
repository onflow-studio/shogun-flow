import { useState } from "react";
import { post, scoped } from "./api.ts";
import { Button } from "./ui.tsx";

/**
 * The owner's revert of a merged pull request, asked twice: the daemon opens a revert pull request
 * that waits on Merge for the owner's click, and opens the issue again.
 */
export function RevertButton({ project, pr, onError }: { project?: string; pr: number; onError(e: string): void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<number | null>(null);
  if (opened) return <span className="text-12 text-muted">{`reverting in #${opened}, on merge`}</span>;
  const revert = () => {
    setConfirm(false);
    setBusy(true);
    post<{ pr: number }>(scoped(`/revert/${pr}`, project))
      .then((r) => setOpened(r.pr))
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };
  return confirm ? (
    <>
      <span className="text-12 text-muted max-md:hidden">{`revert #${pr}? a revert pull request waits on merge for you, the issue opens again`}</span>
      <Button variant="danger" onClick={revert}>
        revert it
      </Button>
      <Button variant="ghost" onClick={() => setConfirm(false)}>
        keep it
      </Button>
    </>
  ) : (
    <Button variant="ghost" disabled={busy} onClick={() => setConfirm(true)} title={`open a pull request that reverts #${pr}`}>
      {busy ? "reverting" : "revert"}
    </Button>
  );
}
