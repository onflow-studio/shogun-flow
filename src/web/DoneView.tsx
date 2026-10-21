import { type BoardViewProps, PageHeader } from "./Shell.tsx";

/** Done: a stub of the redesign's view (SPEC "Done"); the page header with its search, then the view's body. */
export function DoneView({ project, search }: BoardViewProps) {
  return (
    <>
      <PageHeader title="Done" search={search} />
      <div className="board-body">
        <p className="text-muted" data-stub="done">
          What got merged comes here, by day.
          {project ? ` Filtered to ${project}.` : ""}
        </p>
      </div>
    </>
  );
}
