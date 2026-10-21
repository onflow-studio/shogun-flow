import { type BoardViewProps, PageHeader } from "./Shell.tsx";

/** Inbox: a stub of the redesign's view (SPEC "Inbox"); the page header with its search, then the view's body. */
export function InboxView({ project, search }: BoardViewProps) {
  return (
    <>
      <PageHeader title="Inbox" search={search} />
      <div className="board-body">
        <p className="text-muted" data-stub="inbox">
          What needs you comes here: the list and the open decision.
          {project ? ` Filtered to ${project}.` : ""}
        </p>
      </div>
    </>
  );
}
