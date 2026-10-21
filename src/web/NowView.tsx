import { type BoardViewProps, PageHeader } from "./Shell.tsx";

/** Now: a stub of the redesign's view (SPEC "Now"); the page header with its search, then the view's body. */
export function NowView({ project, search }: BoardViewProps) {
  return (
    <>
      <PageHeader title="Now" search={search} />
      <div className="board-body">
        <p className="text-muted" data-stub="now">
          The board of issues in motion comes here: Planning, Ready, Building, Review, To merge.
          {project ? ` Filtered to ${project}.` : ""}
        </p>
      </div>
    </>
  );
}
