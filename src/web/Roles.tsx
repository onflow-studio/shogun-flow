import { useState } from "react";
import type { Role } from "./api.ts";
import { Empty, RoleSquare } from "./ui.tsx";

export function Roles({ roles, dir }: { roles: Role[]; dir: string }) {
  const [open, setOpen] = useState(0);
  const role = roles[open];
  if (!role) return <Empty title="no roles" />;
  return (
    <div className="flex h-full min-h-0 max-md:flex-col">
      <div className="w-full flex-none overflow-auto border-border md:w-80 md:border-r">
        {roles.map((r, i) => (
          <button key={r.name} type="button" onClick={() => setOpen(i)} className={`row focusable w-full py-2 text-left ${i === open ? "focused" : ""}`}>
            <RoleSquare index={i} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{r.title}</span>
              <span className="block text-11 text-dim">
                {r.source} · {r.version} · {r.error ? <span className="text-danger">refused</span> : r.off ? "off" : r.when}
              </span>
            </span>
          </button>
        ))}
        <div className="px-3 py-3 text-12 text-dim">
          a role is a markdown file. put one in <span className="verbatim text-muted">{dir.replace(/^.*\/(\.shogun\/roles)$/, "$1")}/</span> to change a built-in role or add your own, and commit it to share it.
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-auto p-4">
        <div className="text-20 font-semibold">{role.title}</div>
        {role.description && <div className="verbatim mt-1 max-w-[80ch] text-muted">{role.description}</div>}
        {role.error ? (
          <div className="verbatim mt-2 max-w-[80ch] text-13 text-danger">refused, it never runs: {role.error}</div>
        ) : (
          <div className="mt-2 text-13 text-muted">
            runs <span className="verbatim text-text">{role.when}</span>
            {role.off && <span className="text-warning"> · turned off in this project (settings, roles)</span>}
          </div>
        )}
        <pre className="screen verbatim mt-3 whitespace-pre-wrap p-3 text-muted">{role.prompt}</pre>
      </div>
    </div>
  );
}
