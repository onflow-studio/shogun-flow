import { Component, type ReactNode } from "react";

/**
 * Holds a page that breaks while rendering, so the rail, the header and the status bar stay: in the
 * page's place, what broke in one line and reload, or, when the daemon serves a newer board than this
 * tab runs (an answer whose shape changed), that a new version is ready. React logs the error to the
 * console as before. Going to another page (`page` changes) clears it.
 */
type Props = { page: string; outdated: boolean; children?: ReactNode };

export class PageBoundary extends Component<Props, { error: Error | null; page: string }> {
  state = { error: null as Error | null, page: this.props.page };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: { page: string }) {
    return props.page === state.page ? null : { error: null, page: props.page };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-6">
        {this.props.outdated ? (
          <span className="text-muted">a new version of the board is ready</span>
        ) : (
          <span className="verbatim min-w-0 truncate text-danger">this page broke: {error.message || error.name}</span>
        )}
        <button type="button" className="text-accent hover:underline" onClick={() => location.reload()}>
          reload
        </button>
      </div>
    );
  }
}
