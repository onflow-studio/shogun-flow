// One click to turn a role on or off in this project, where the board says it is off.
import { useState } from "react";
import { post, scoped } from "./api.ts";
import { Button } from "./ui.tsx";

export function RoleSwitch({ project, role, on, onDone }: { project: string; role: string; on: boolean; onDone?(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flip = () => {
    setBusy(true);
    setError(null);
    post(scoped(`/roles/${encodeURIComponent(role)}/switch`, project), { on: !on })
      .then(() => onDone?.())
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <span className="inline-flex items-center gap-2">
      <Button variant={on ? "ghost" : undefined} disabled={busy} onClick={flip}>
        {busy ? (on ? "turning off…" : "turning on…") : on ? "turn off" : "turn on"}
      </Button>
      {error && <span className="verbatim text-12 text-danger">{error}</span>}
    </span>
  );
}
