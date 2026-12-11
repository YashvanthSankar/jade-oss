import { StatusBoard } from "@/components/site/StatusBoard";
import { siteMeta } from "@/lib/site/pages";

export const metadata = siteMeta("/status");

/** /status (Tasks 28, 29): a live check from the visitor's browser of this server's API, its database and its build. */
export default function StatusPage() {
  return (
    <article data-page="status" aria-labelledby="status-h">
      <header className="frame dhead">
        <div className="eyebrow" data-rise="">
          Trust
        </div>
        <h1 className="h1p" id="status-h" data-rise="">
          Status
        </h1>
        <p className="lead-p" data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
          A live check of this Jade server, made from your browser when you open the page. No third-party monitor and no stored history.
        </p>
      </header>
      <div className="frame">
        <StatusBoard />
      </div>
    </article>
  );
}
