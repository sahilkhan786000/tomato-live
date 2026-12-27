import type { ReactNode } from "react";
import { CircleAlert, PackageOpen, ArrowUpRight } from "lucide-react";
import { Button } from "./components/ui/button";
import type { Status } from "./api";

export const short = (id: string) => id.slice(0, 7).toUpperCase();
export const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(
    paise / 100,
  );
export const title = (text: string) =>
  text
    .toLowerCase()
    .split("_")
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
export const when = (iso: string) =>
  new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
export const done = (status: Status) =>
  status === "DELIVERED" || status === "CANCELLED";
export const message = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong. Try again.";

export function StatusPill({ status }: { status: string }) {
  return (
    <span className={"pill " + status.toLowerCase()}>
      <span />
      {title(status)}
    </span>
  );
}
export function Panel({
  title,
  aside,
  children,
  className = "",
  focus,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  focus?: string;
}) {
  return (
    <section className={"panel " + className} data-demo-focus={focus}>
      <header className="panel-heading">
        <h2>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}
export function Empty({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="empty">
      <PackageOpen size={23} aria-hidden />
      <strong>{title}</strong>
      <p>{detail}</p>
    </div>
  );
}
export function ErrorNote({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  if (!error) return null;
  return (
    <div role="alert" className="error-note">
      <CircleAlert size={17} aria-hidden />
      <span>{message(error)}</span>
      {retry && (
        <Button className="secondary" onClick={retry}>
          Retry
        </Button>
      )}
    </div>
  );
}
export function Skeleton() {
  return (
    <div className="skeleton-stack" aria-label="Loading" role="status">
      <span />
      <span />
      <span />
    </div>
  );
}
export function Heading({
  eyebrow,
  title,
  detail,
  action,
}: {
  eyebrow: string;
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <header className="page-heading">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="muted">{detail}</p>
      </div>
      {action}
    </header>
  );
}
export function DocsLink() {
  return (
    <a className="text-link" href="/docs/" target="_blank" rel="noreferrer">
      API documentation <ArrowUpRight size={15} aria-hidden />
    </a>
  );
}
