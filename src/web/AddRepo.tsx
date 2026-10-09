import { useEffect, useRef, useState } from "react";
import { type AddRepo as AddBody, ago, ApiError, get, post, type RepoChoice } from "./api.ts";
import { Panel } from "./Settings.tsx";
import { Nav } from "./Setup.tsx";
import { Button, Orb } from "./ui.tsx";

/** How long typing must pause before GitHub is searched. */
const DEBOUNCE_MS = 300;

/** Why a repository cannot be picked, or null when it can. */
const held = (r: RepoChoice) => (r.served ? "on the list" : r.archived ? "archived" : null);

/** A path under a home folder, as `~/…`: shorter to read, and the daemon takes it back as written. */
const short = (path: string) => path.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~");

interface Found {
  q: string;
  repos: RepoChoice[];
  exact: string | null;
  more: boolean;
  page: number;
  loading: boolean;
  error: string | null;
}

/**
 * Puts a repository on the list (machine-wide, before any project is open): search every owner gh
 * can see, or paste a URL or `owner/name`, use the clone on this machine or clone it, then it opens
 * on its setup. Nothing runs until it is started there.
 */
export function AddRepo({ canBack, onAdded }: { canBack: boolean; onAdded(project: string, warning: string | null): void }) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found>({ q: "", repos: [], exact: null, more: false, page: 0, loading: true, error: null });
  const [picked, setPicked] = useState<RepoChoice | null>(null);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLLIElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);

  /** Reads page `page` of `q`'s results, unless the box has moved on by the time it answers. */
  const load = (query: string, page: number) => {
    setFound((f) => (page === 1 ? { q: query, repos: [], exact: null, more: false, page: 0, loading: true, error: null } : { ...f, loading: true, error: null }));
    get<{ repos: RepoChoice[]; exact: string | null; more: boolean }>(`/api/github/repos?q=${encodeURIComponent(query)}&page=${page}`)
      .then((r) =>
        setFound((f) => {
          if (f.q !== query) return f;
          const have = new Set(f.repos.map((x) => x.slug));
          return { q: query, repos: [...f.repos, ...r.repos.filter((x) => !have.has(x.slug))], exact: page === 1 ? r.exact : f.exact, more: r.more, page, loading: false, error: null };
        }),
      )
      .catch((e: Error) => setFound((f) => (f.q === query ? { ...f, loading: false, error: e.message } : f)));
  };

  useEffect(() => load(q, 1), [q]);

  // A pasted URL or a full owner/name that GitHub has is picked at once.
  useEffect(() => {
    const r = found.exact ? found.repos.find((x) => x.slug === found.exact) : undefined;
    if (r && !held(r) && picked?.slug !== r.slug) pick(r);
  }, [found.exact]);

  // More as the end of the list scrolls into view.
  useEffect(() => {
    const el = end.current;
    if (!el || !found.more || found.loading || found.error) return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && load(found.q, found.page + 1));
    seen.observe(el);
    return () => seen.disconnect();
  }, [found]);

  const pick = (r: RepoChoice) => {
    if (held(r)) return;
    setPicked(r);
    setPath(short(r.cloneTo));
    setError(null);
    setPathError(null);
    requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };

  const add = () => {
    if (!picked || !path.trim()) return;
    setBusy(true);
    setError(null);
    setPathError(null);
    const body: AddBody = { slug: picked.slug, path: path.trim(), ...(picked.local ? {} : { clone: true }) };
    post<{ project: string; warning?: string | null }>("/api/projects/add", body)
      .then((r) => onAdded(r.project, r.warning ?? null))
      .catch((e: Error) => {
        const fields = e instanceof ApiError ? e.fields : {};
        if (fields.path) setPathError(fields.path);
        if (!fields.path || e.message !== fields.path) setError(e.message);
      })
      .finally(() => setBusy(false));
  };

  const clone = !!picked && !picked.local;

  return (
    <div className="mx-auto max-w-[880px] px-6 py-8 max-md:px-0 max-md:py-0">
      <div className="mb-6 max-md:mb-4 max-md:px-4 max-md:pt-5">
        <div className="text-12 text-muted">before setup</div>
        <h1 className="mt-1 text-20 font-semibold normal-case">
          Add a <span className="flow-text">repository</span>
        </h1>
        <p className="mt-1 text-13 text-muted">pick where its issues and pull requests live; it opens on its setup next, and nothing runs until you start it.</p>
      </div>

      <div className="overflow-hidden rounded-[4px] border border-border bg-surface max-md:rounded-none max-md:border-x-0">
        <div className="flex items-center gap-3 border-b border-border bg-raised px-3 py-2">
          <input
            className="field verbatim min-w-0 flex-1"
            aria-label="search repositories"
            placeholder="type a name or owner/name, or paste a github url"
            spellCheck={false}
            autoComplete="off"
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              const first = found.repos.find((r) => !held(r));
              if (e.key === "Enter" && first && found.q === text.trim()) pick(first);
            }}
          />
          {(found.loading || text.trim() !== q) && <Orb state="searching" label="searching github" />}
        </div>
        {found.error && !found.repos.length ? (
          <div className="verbatim px-3 py-4 text-13 text-danger">{found.error}</div>
        ) : !found.repos.length ? (
          found.loading || text.trim() !== q ? (
            <div className="px-3 py-4 text-muted">{q ? <>searching github for <span className="verbatim">{q}</span></> : "reading your repositories"}</div>
          ) : (
            <div className="px-3 py-4 text-muted">{q ? <>no repository matches <span className="verbatim">{q}</span> that gh can see</> : "gh sees no repository yet"}</div>
          )
        ) : (
          <>
          <div className="row min-h-0 cursor-default py-1 text-11 text-muted hover:bg-transparent max-md:hidden" aria-hidden="true">
            <span className="w-64 flex-none">repository</span>
            <span className="min-w-0 flex-1">description</span>
            <span className="w-24 flex-none text-right">last push</span>
            <span className="w-44 flex-none text-right">on this machine</span>
          </div>
          <ul className="md:max-h-[min(52vh,520px)] md:overflow-auto" role="listbox" aria-label="repositories">
            {found.repos.map((r) => (
              <RepoRow key={r.slug} repo={r} selected={picked?.slug === r.slug} onPick={() => pick(r)} />
            ))}
            {(found.more || found.error) && (
              <li ref={end} className="px-3 py-2 text-12 text-muted">
                {found.error ? (
                  <span className="verbatim text-danger">
                    {found.error}{" "}
                    <button type="button" className="cursor-pointer underline" onClick={() => load(found.q, found.page + 1)}>
                      retry
                    </button>
                  </span>
                ) : (
                  "reading more…"
                )}
              </li>
            )}
          </ul>
          </>
        )}
      </div>

      {picked && (
        <div ref={panel} key={picked.slug} className="step-in mt-4 scroll-mb-20">
          <Panel title={<span className="verbatim">{picked.slug}</span>} about={clone ? "not on this machine yet: it is cloned first, then set up" : "already on this machine: setup works in this clone"}>
            <div className="grid gap-x-8 gap-y-3 border-b border-border px-6 py-4 last:border-b-0 md:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] max-md:px-4">
              <div className="min-w-0">
                <div className="text-15 font-medium">{clone ? "clone it into" : "use the clone at"}</div>
                <div className="mt-1 text-13 leading-relaxed text-muted">{clone ? "a folder that does not exist yet" : "a clone of this repository on this machine"}</div>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-2 self-center">
                <input className="field verbatim w-full" aria-label={clone ? "clone into" : "clone path"} aria-invalid={!!pathError} spellCheck={false} autoComplete="off" value={path} style={pathError ? { borderColor: "var(--color-danger)" } : undefined} onChange={(e) => (setPath(e.target.value), setPathError(null))} onKeyDown={(e) => e.key === "Enter" && add()} />
                {pathError && <div className="verbatim w-full text-12 text-danger">{pathError}</div>}
              </div>
            </div>
            {!picked.hasIssues && <div className="flex items-center gap-3 px-6 py-3 text-13 text-warning max-md:px-4">its github issues are off: turn them on, or take issues from linear in setup</div>}
          </Panel>
        </div>
      )}

      {picked && <AddPlan slug={picked.slug} clone={clone} path={path.trim()} />}

      <div className="mt-4">
        {error && <div className="verbatim mb-1 text-right text-13 text-danger max-md:px-4">{error}</div>}
        <Nav onBack={canBack ? () => history.back() : null} hint={!picked ? <span className="max-md:hidden">pick a repository to go on</span> : undefined}>
          {busy && <Orb state="connecting" label={clone ? "cloning" : "adding"} />}
          <Button variant={picked ? "primary" : "secondary"} disabled={!picked || !path.trim() || busy} onClick={add}>
            {busy ? (clone ? "cloning…" : "adding…") : "add and set up →"}
          </Button>
        </Nav>
      </div>
    </div>
  );
}

/** The labels setup makes on GitHub, as a new config names them. */
const LABELS = ["ready", "shogun:working", "shogun:review", "shogun:hold", "shogun:plan"];

/** What adding the picked repository will do, in order, before anything is done. */
export function AddPlan({ slug, clone, path }: { slug: string; clone: boolean; path: string }) {
  const where = path || "…";
  return (
    <div className="mt-4 px-1 max-md:px-4" aria-label="what adding does">
      <div className="mb-2 text-12 text-muted">adding it will</div>
      <ol className="grid gap-1.5 text-13 leading-relaxed text-muted">
        {clone && (
          <li>
            clone <span className="verbatim text-text">{slug}</span> into <span className="verbatim text-text">{where}</span>
          </li>
        )}
        <li>
          create the labels on github:{" "}
          {LABELS.map((l, i) => (
            <span key={l}>
              {i > 0 && ", "}
              <span className="verbatim text-text">{l}</span>
            </span>
          ))}
        </li>
        <li>
          write <span className="verbatim text-text">shogun.config.json</span> and a <span className="verbatim text-text">.shogun/</span> folder in <span className="verbatim text-text">{where}</span>, uncommitted
        </li>
      </ol>
      <p className="mt-2 text-13 text-muted">nothing starts until you press start on its setup page.</p>
    </div>
  );
}

/** One repository: its slug, what it is, when it moved, and where it is on this machine. */
function RepoRow({ repo, selected, onPick }: { repo: RepoChoice; selected: boolean; onPick(): void }) {
  const why = held(repo);
  const pushed = repo.pushedAt ? Date.parse(repo.pushedAt) : NaN;
  return (
    <li role="option" aria-selected={selected} aria-disabled={!!why}>
      <button type="button" disabled={!!why} onClick={onPick} className={`row min-h-9 w-full py-1.5 text-left max-md:flex-wrap max-md:gap-x-3 max-md:gap-y-0.5 max-md:py-2.5 ${selected ? "focused" : ""} ${why ? "cursor-default opacity-50 hover:bg-transparent" : ""}`}>
        <span className="flex w-64 min-w-0 flex-none items-center gap-2 max-md:w-full">
          <span className={`verbatim truncate ${why ? "text-muted" : "text-text"} ${selected ? "font-medium" : ""}`}>{repo.slug}</span>
          {repo.private && <span className="flex-none rounded-[2px] border border-border px-1.5 text-11 leading-4 text-muted">private</span>}
        </span>
        <span className="verbatim min-w-0 flex-1 truncate text-muted max-md:basis-full">{repo.description || <span className="text-muted">no description</span>}</span>
        <span className="w-24 flex-none whitespace-nowrap text-right text-11 text-muted max-md:order-last max-md:w-auto">{why ?? (Number.isFinite(pushed) ? `${ago(pushed)} ago` : "")}</span>
        <span className={`w-44 flex-none truncate text-right text-12 text-muted max-md:w-auto max-md:flex-1 max-md:text-left ${repo.local ? "verbatim" : ""}`} title={repo.local ?? undefined}>
          {repo.local ? short(repo.local) : "not on this machine"}
        </span>
      </button>
    </li>
  );
}
