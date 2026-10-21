import { type BoardViewProps, PageHeader } from "./Shell.tsx";

/** Next: a stub of the redesign's view (SPEC "Next"); the page header with its search, then the view's body. */
export function NextView({ project, search }: BoardViewProps) {
  return (
    <>
      <PageHeader title="Next" search={search} />
      <div className="board-body">
        <p className="text-muted" data-stub="next">
          What comes next comes here: Up next, Backlog and Waiting, beside the product manager.
          {project ? ` Filtered to ${project}.` : ""}
        </p>
      </div>
    </>
  );
}
