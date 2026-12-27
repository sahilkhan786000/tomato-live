import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { UserPlus } from "lucide-react";
import { api } from "./api";
import { Button } from "./components/ui/button";
import { ErrorNote, Panel, when, Skeleton } from "./ui";

type Invitation = { email: string; code: string; expires_at: string };
export function AdminInvite() {
  const cache = useQueryClient();
  const [result, setResult] = useState<Invitation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState("");
  function reset() {
    setResult(undefined);
    setNotice("");
    setError(undefined);
  }
  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const input = new FormData(form);
    setBusy(true);
    reset();
    try {
      const created = await api<Invitation>("/admin/invitations", {
        method: "POST",
        body: { email: input.get("email"), password: input.get("password") },
      });
      form.reset();
      setResult(created);
      void cache.invalidateQueries({ queryKey: ["admin-invitations"] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <details
        className="panel owner-invite"
        onToggle={(e) => {
          if (!e.currentTarget.open) reset();
        }}
      >
        <summary>
          <UserPlus size={18} aria-hidden /> Invite admin
        </summary>
        <div className="column">
          {result ? (
            <>
              <p>
                Share this code privately with <strong>{result.email}</strong>.
                They can sign up at{" "}
                <a
                  className="text-link"
                  href="/admin/register"
                  target="_blank"
                  rel="noreferrer"
                >
                  Admin registration
                </a>{" "}
                with that email, their name and their own password.
              </p>
              <label>
                Invitation code
                <input
                  readOnly
                  value={result.code}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </label>
              <p className="fine muted">
                Valid once until {new Date(result.expires_at).toLocaleString()}.
                Copy it before closing. No email was sent.
              </p>
              <div className="row wrap">
                <Button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(result.code);
                      setNotice("Code copied.");
                    } catch {
                      setNotice("Select the code and copy it manually.");
                    }
                  }}
                >
                  Copy code
                </Button>
                <Button type="button" className="secondary" onClick={reset}>
                  Done
                </Button>
                <span role="status">{notice}</span>
              </div>
            </>
          ) : (
            <form className="column" onSubmit={invite}>
              <p className="fine muted">
                The new admin can view production operations. Only you can
                invite others. A new code replaces any previous code for this
                email.
              </p>
              <label>
                New admin’s email
                <input
                  type="email"
                  name="email"
                  required
                  maxLength={254}
                  autoComplete="off"
                />
              </label>
              <label>
                Confirm your owner password
                <input
                  type="password"
                  name="password"
                  required
                  autoComplete="current-password"
                />
              </label>
              <ErrorNote error={error} />
              <Button disabled={busy}>
                {busy ? "Creating invitation…" : "Create invitation"}
              </Button>
            </form>
          )}
        </div>
      </details>
      <AdminList reset={reset} />
    </>
  );
}
type Member = {
  id: string;
  adminId: string | null;
  name: string | null;
  email: string;
  state: "Pending" | "Expired" | "Inactive" | "Active";
  at: string;
};
function AdminList({ reset }: { reset: () => void }) {
  const query = useQuery({
    queryKey: ["admin-invitations"],
    queryFn: ({ signal }) =>
      api<{ members: Member[] }>("/admin/invitations", { signal }),
    refetchInterval: 10000,
    gcTime: 0,
  });
  const [target, select] = useState<Member>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<unknown>();
  async function remove(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!target || busy) return;
    setBusy(true);
    setError(undefined);
    const password = new FormData(e.currentTarget).get("password");
    try {
      await api<void>("/admin/invitations/" + target.id + "/remove", {
        method: "POST",
        body: { adminId: target.adminId, password },
      });
      reset();
      select(undefined);
      setMessage(
        (target.adminId
          ? "Removed admin access for "
          : "Removed invitation for ") +
          target.email +
          ".",
      );
    } catch (err) {
      setError(err);
    } finally {
      await query.refetch();
      setBusy(false);
    }
  }
  return (
    <Panel title="Admin access" className="admin-access">
      <ErrorNote error={query.error} retry={() => void query.refetch()} />
      {query.isPending && <Skeleton />}
      {message && <p role="status">{message}</p>}
      {target ? (
        <form className="column" onSubmit={remove}>
          <p>
            <strong>
              {target.adminId ? "Remove admin" : "Remove invitation"} ·{" "}
              {target.email}
            </strong>
          </p>
          <p>
            {target.adminId
              ? "This permanently deletes their admin login and ends dashboard access. Order history stays intact."
              : "This removes the invitation. Its code can no longer be used."}
          </p>
          <label>
            Owner password
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              required
              minLength={12}
            />
          </label>
          <ErrorNote error={error} />
          <div className="row wrap">
            <Button
              type="button"
              disabled={busy}
              className="secondary"
              onClick={() => select(undefined)}
            >
              Cancel
            </Button>
            <Button disabled={busy}>
              {busy ? "Removing…" : "Confirm removal"}
            </Button>
          </div>
        </form>
      ) : (
        <div className="admin-list">
          {query.data?.members.length === 0 && (
            <p className="fine muted">
              Admins and pending invitations will appear here when you invite
              someone.
            </p>
          )}
          {query.data?.members.map((m) => (
            <div className="admin-member" key={m.id}>
              <div>
                <strong>{m.name || m.email}</strong>
                {m.name && <p>{m.email}</p>}
                <small className="muted">
                  {m.state} ·{" "}
                  {m.adminId || m.state === "Inactive"
                    ? "Joined"
                    : m.state === "Pending"
                      ? "Expires"
                      : "Expired"}{" "}
                  {when(m.at)}
                </small>
              </div>
              {m.state !== "Inactive" && (
                <button
                  className="text-link"
                  disabled={busy}
                  onClick={() => {
                    select(m);
                    setMessage("");
                    setError(undefined);
                  }}
                >
                  {m.adminId
                    ? "Remove admin"
                    : m.state === "Pending"
                      ? "Revoke invitation"
                      : "Dismiss"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
