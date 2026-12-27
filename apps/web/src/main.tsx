import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useNavigate,
  useParams,
} from "react-router-dom";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { lazy, Suspense, useState, useEffect, useRef } from "react";
import { AccountForm, Home, accountRoles, type AccountRole } from "./entry";
import { useGuidedPlayer } from "./guided-controls";
import {
  Activity,
  FlaskConical,
  ArrowDownRight,
  ArrowRight,
  Bike,
  ChartNoAxesColumn,
  ChevronRight,
  CircleDot,
  Copy,
  KeyRound,
  X,
  ChefHat,
  LogOut,
  MapPin,
  ShoppingBag,
} from "lucide-react";
import {
  api,
  ApiError,
  type Actor,
  type Demo,
  type Identity,
  type Workspace,
} from "./api";
import { Button } from "./components/ui/button";
import { FleetMap } from "./map";
import { Customer } from "./customer";
import {
  OperationsDesk,
  RestaurantDesk,
  RiderDesk,
  useDemoMovement,
} from "./roles";
import { DocsLink, Empty, ErrorNote, short, Skeleton } from "./ui";
import "./style.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } },
});
const Lab = lazy(() => import("./simulation-lab"));
const roles = [
  {
    slug: "customer",
    role: "CUSTOMER",
    label: "Customer",
    icon: ShoppingBag,
    detail: "Order and track",
  },
  {
    slug: "restaurant",
    role: "RESTAURANT",
    label: "Restaurant",
    icon: ChefHat,
    detail: "Manage the kitchen",
  },
  {
    slug: "rider",
    role: "RIDER",
    label: "Rider",
    icon: Bike,
    detail: "Manage deliveries",
  },
  {
    slug: "operations",
    role: "ADMIN",
    label: "Operations",
    icon: ChartNoAxesColumn,
    detail: "Monitor dispatch",
  },
] as const;
type Session = { demo: Demo } | { actor: Actor; identity: Identity };
const isDemo = (session: Session): session is { demo: Demo } =>
  "demo" in session;

function Brand() {
  return (
    <Link to="/" className="brand">
      <span className="brand-icon">
        <Bike size={20} strokeWidth={2.5} />
      </span>
      <span>
        Tomato<span className="brand-live"> Live</span>
      </span>
    </Link>
  );
}

function StatusSignal() {
  const probe = useQuery({
    queryKey: ["ready"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/ready", { signal });
      if (!response.ok) throw new Error("Unavailable");
      return true;
    },
    refetchInterval: 15000,
  });
  return (
    <span className={"connection " + (probe.isError ? "down" : "")}>
      <i />
      {probe.isPending
        ? "Checking services"
        : probe.isError
          ? "Service unavailable"
          : "Services ready"}
    </span>
  );
}

function Evaluation({
  session,
  setSession,
  showKey,
}: {
  session: Session | null;
  setSession: (session: Session) => void;
  showKey: (value: string) => void;
}) {
  const navigate = useNavigate();
  const [token, setToken] = useState("");
  const demo = useMutation({
    mutationFn: () =>
      api<Demo & { workspaceKey: string }>("/demo/session", { method: "POST" }),
    onSuccess: ({ workspaceKey, ...created }) => {
      created.restaurants.sort((a, b) => a.id.localeCompare(b.id));
      setSession({ demo: created });
      showKey(workspaceKey);
      demo.reset();
      navigate("/workspace/customer");
    },
  });
  const connect = useMutation({
    mutationFn: async (): Promise<Session> => {
      const key = token.trim();
      if (key.startsWith("tlw_")) {
        const restored = await api<Demo>("/demo/resume", {
          method: "POST",
          token: key,
        });
        restored.restaurants.sort((a, b) => a.id.localeCompare(b.id));
        return { demo: restored };
      }
      const identity = await api<Identity>("/evaluation/identity", {
        token: key,
      });
      return { identity, actor: { id: identity.id, token: key } };
    },
    onSuccess: (restored) => {
      setSession(restored);
      setToken("");
      navigate(
        "/workspace/" +
          (isDemo(restored)
            ? "customer"
            : restored.identity.role.toLowerCase()),
      );
    },
  });
  return (
    <div className="landing">
      <header className="landing-nav">
        <Brand />
        <nav>
          <a href="#workflows">Workflows</a>
          <a href="#connect">Connect</a>
          <DocsLink />
        </nav>
        <StatusSignal />
      </header>
      <main>
        <section className="hero">
          <div className="hero-text">
            <div className="hero-kicker">
              <CircleDot size={16} /> ORDER DISPATCH & TRACKING
            </div>
            <h1>
              From kitchen
              <br />
              to doorstep<span>.</span>
            </h1>
            <p>
              One workspace for the order, the kitchen, and the rider. Follow
              each handoff as it happens.
            </p>
            <div className="row wrap hero-actions">
              {session ? (
                <Link
                  className="primary-link"
                  to={
                    "/workspace/" +
                    (isDemo(session)
                      ? "customer"
                      : session.identity.role.toLowerCase())
                  }
                >
                  Resume workspace <ArrowRight size={18} />
                </Link>
              ) : (
                <Button onClick={() => demo.mutate()} disabled={demo.isPending}>
                  {demo.isPending ? "Creating demo…" : "Launch evaluation demo"}{" "}
                  <ArrowRight size={18} />
                </Button>
              )}
              <a href="#connect" className="text-link">
                Use a workspace access key <ArrowDownRight size={16} />
              </a>
            </div>
            <p className="fine muted">
              Evaluation mode uses simulated actors, locations and payments with
              the live API.
            </p>
            <ErrorNote error={demo.error} />
          </div>
          <div className="hero-route">
            <div className="hero-route-header">
              <span>
                <MapPin size={17} /> New Delhi
              </span>
              <span className="map-preview-label">Service area preview</span>
            </div>
            <FleetMap pins={[]} label="New Delhi service area preview" />
            <div className="handoff">
              <span>
                <ShoppingBag size={18} /> Order placed
              </span>
              <ChevronRight size={16} />
              <span>
                <ChefHat size={18} /> Kitchen ready
              </span>
              <ChevronRight size={16} />
              <span>
                <Bike size={18} /> Rider dispatched
              </span>
            </div>
          </div>
        </section>
        <section className="landing-section" id="workflows">
          <header>
            <p className="eyebrow">WORKSPACES</p>
            <h2>Every handoff has a home.</h2>
          </header>
          <div className="role-cards">
            {roles.map(({ label, icon: Icon, detail, slug }) => (
              <article key={slug}>
                <Icon size={23} />
                <h3>{label}</h3>
                <p>{detail}</p>
              </article>
            ))}
          </div>
        </section>
        <section className="landing-section connect-section" id="connect">
          <div>
            <p className="eyebrow">EXISTING ACCESS</p>
            <h2>Resume existing workspace</h2>
            <p className="muted">
              Paste your saved key to reopen the same evaluation workspace.
            </p>
          </div>
          <form
            className="column"
            onSubmit={(event) => {
              event.preventDefault();
              connect.mutate();
            }}
          >
            <label>
              Workspace Access Key
              <input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                required
              />
            </label>
            <ErrorNote error={connect.error} />
            <Button disabled={connect.isPending || !token.trim()}>
              {connect.isPending ? "Connecting…" : "Open workspace"}
            </Button>
          </form>
        </section>
      </main>
      <footer className="landing-footer">
        <Brand />
        <DocsLink />
      </footer>
    </div>
  );
}

function WorkspaceKeyDialog({
  value,
  dismiss,
}: {
  value: string;
  dismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  const [copying, setCopying] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  async function copy() {
    setCopying(true);
    try {
      await navigator.clipboard.writeText(value);
      dismiss();
    } catch {
      setCopying(false);
      setFailed(true);
      field.current?.focus();
      field.current?.select();
    }
  }
  return (
    <dialog
      ref={dialog}
      className="key-dialog"
      aria-labelledby="key-title"
      aria-describedby="key-help"
      onCancel={dismiss}
    >
      <div className="key-header">
        <span>
          <KeyRound size={22} aria-hidden />
        </span>
        <button aria-label="Close without copying" onClick={dismiss}>
          <X size={19} />
        </button>
      </div>
      <h2 id="key-title">Save your workspace key</h2>
      <p id="key-help">
        Your demo is ready. Copy this key now to reopen all four views from the
        Evaluation Demo page. It’s valid for <strong>8 hours</strong> from
        creation.
      </p>
      <label>
        Workspace Access Key
        <input
          ref={field}
          readOnly
          value={value}
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
          onCopy={(event) => {
            const input = event.currentTarget;
            if (
              input.selectionStart === 0 &&
              input.selectionEnd === value.length
            ) {
              event.clipboardData.setData("text/plain", value);
              event.preventDefault();
              dismiss();
            }
          }}
        />
      </label>
      <p className="fine">
        Keep it private. Anyone with this key can use your demo workspace.
        You’ll only see it once.
      </p>
      {failed && (
        <p role="alert">
          Clipboard access is blocked. Copy the selected key using Ctrl+C, ⌘C or
          your device’s Copy menu.
        </p>
      )}
      <Button onClick={copy} disabled={copying}>
        <Copy size={17} /> {copying ? "Copying…" : "Copy workspace key"}
      </Button>
    </dialog>
  );
}

function WorkspaceShell({
  session,
  leave,
  accountRole,
  replaceDemo,
}: {
  session: Session;
  accountRole?: AccountRole;
  replaceDemo?: (demo: Demo) => void;
  leave: () => void;
}) {
  const params = useParams();
  const role =
    accountRole === "admin" ? "operations" : (accountRole ?? params.role);
  const [kitchen, setKitchen] = useState(0);
  const [moving, setMoving] = useState(false);
  const demo = isDemo(session) ? session.demo : undefined;
  const tabs = isDemo(session)
    ? [
        ...roles,
        { slug: "simulation-lab", label: "Simulation Lab", icon: FlaskConical },
      ]
    : roles.filter((tab) => tab.role === session.identity.role);
  const current = tabs.find((tab) => tab.slug === role);
  const actor = isDemo(session)
    ? role === "rider"
      ? session.demo.riders[0]
      : role === "restaurant"
        ? session.demo.restaurants[kitchen]
        : session.demo.customers[0]
    : session.actor;
  const player = useGuidedPlayer(
    demo && replaceDemo
      ? (next) => {
          setKitchen(0);
          setMoving(false);
          replaceDemo(next);
        }
      : undefined,
  );
  const data = useQuery({
    queryKey: ["workspace", actor.token],
    enabled: !!current && role !== "operations" && role !== "simulation-lab",
    queryFn: ({ signal }) =>
      api<Workspace>("/workspace", { token: actor.token, signal }),
    refetchInterval: role === "rider" ? 2000 : 5000,
  });
  const rider = data.data?.rider;
  const motionWorkspace =
    demo ??
    (accountRole === "rider" && rider
      ? {
          near: { lat: rider.lat, lng: rider.lng },
          riders: [actor],
          customers: [],
          restaurants: [],
        }
      : undefined);
  const movementError = useDemoMovement(
    motionWorkspace,
    moving && !player.active,
  );
  if (!current) return <Navigate to={"/workspace/" + tabs[0].slug} replace />;
  return (
    <div className="workspace">
      <aside className="sidebar">
        <Brand />
        <div className="sidebar-label">WORKSPACES</div>
        <nav aria-label="Workspaces">
          {tabs.map(({ slug, icon: Icon, label }) => (
            <NavLink
              key={slug}
              to={
                accountRole
                  ? "/" + accountRole + "/dashboard"
                  : "/workspace/" + slug
              }
            >
              <Icon size={19} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="sidebar-session">
            <span className="session-avatar">{current.label[0]}</span>
            <span>
              <strong>
                {(!isDemo(session) && session.identity.displayName) ||
                  current.label}
              </strong>
              <small>
                {demo ? "Evaluation session" : "#" + short(actor.id)}
              </small>
            </span>
          </div>
          <button className="text-link" onClick={leave}>
            <LogOut size={16} /> {accountRole ? "Sign out" : "Exit session"}
          </button>
        </div>
      </aside>
      <div className="workspace-main">
        <header className="topbar">
          <div className="row">
            <Activity size={17} />
            <span>Workspace</span>
            <ChevronRight size={14} />
            <strong>{current.label}</strong>
          </div>
          <div className="row wrap">
            {demo && <span className="demo-label">Evaluation demo</span>}
            <StatusSignal />
          </div>
        </header>
        <main className="workspace-content">
          {demo && <div className="guided-entry">{player.controls}</div>}
          {demo && role === "restaurant" && (
            <label className="kitchen-select">
              Switch demo kitchen
              <select
                value={kitchen}
                onChange={(event) => setKitchen(Number(event.target.value))}
              >
                {demo.restaurants.map((r, index) => (
                  <option key={r.id} value={index}>
                    Demo kitchen {index + 1}
                  </option>
                ))}
              </select>
            </label>
          )}
          {demo && role === "simulation-lab" ? (
            <Suspense fallback={<Skeleton />}>
              <Lab key={actor.id} token={actor.token} />
            </Suspense>
          ) : role === "operations" ? (
            <OperationsDesk
              key={actor.token}
              token={actor.token}
              isDemo={!!demo}
            />
          ) : data.isPending ? (
            <Skeleton />
          ) : data.isError && !data.data ? (
            <ErrorNote error={data.error} retry={() => void data.refetch()} />
          ) : !data.data ? (
            <Empty
              title="Workspace unavailable"
              detail="Refresh your session to load its data."
            />
          ) : (
            <>
              <ErrorNote error={data.error} retry={() => void data.refetch()} />
              {role === "customer" ? (
                <Customer
                  key={actor.id}
                  orders={data.data.orders}
                  restaurants={data.data.restaurants}
                  token={actor.token}
                  demo={demo}
                  evaluation={!accountRole}
                  canPay={data.data.mock_payment ?? !!demo}
                  guidedReply={
                    player.evidence.orderId === data.data.orders[0]?.id
                      ? player.evidence.support
                      : undefined
                  }
                  guidedAsking={player.active && player.evidence.asking}
                />
              ) : role === "restaurant" ? (
                <RestaurantDesk
                  key={actor.id}
                  orders={data.data.orders}
                  token={actor.token}
                />
              ) : (
                <RiderDesk
                  data={data.data}
                  actorId={actor.id}
                  token={actor.token}
                  isDemo={!!demo}
                  moving={moving}
                  setMoving={setMoving}
                  movementError={movementError}
                  receivedAt={data.dataUpdatedAt}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function AccountDashboard({ slug }: { slug: AccountRole }) {
  const navigate = useNavigate();
  const session = useQuery({
    queryKey: ["account-session"],
    queryFn: ({ signal }) => api<Identity>("/auth/session", { signal }),
    refetchInterval: 60_000,
  });
  const signOut = useMutation({
    mutationFn: () => api<void>("/auth/logout", { method: "POST" }),
    onSuccess: () => {
      queryClient.clear();
      navigate("/" + slug + "/login", { replace: true });
    },
  });
  if (
    session.error instanceof ApiError &&
    [401, 403].includes(session.error.status)
  )
    return <Navigate to={"/" + slug + "/login"} replace />;
  if (session.isPending)
    return (
      <div className="account-status">
        <Skeleton />
      </div>
    );
  if (!session.data)
    return (
      <div className="account-status">
        <Brand />
        <ErrorNote error={session.error} retry={() => void session.refetch()} />
      </div>
    );
  if (session.data.role !== accountRoles[slug].role)
    return (
      <Navigate
        to={"/" + session.data.role.toLowerCase() + "/dashboard"}
        replace
      />
    );
  return (
    <>
      {signOut.isError && (
        <div className="account-status">
          <ErrorNote error={signOut.error} retry={() => signOut.mutate()} />
        </div>
      )}
      <WorkspaceShell
        key={session.data.id}
        session={{
          identity: session.data,
          actor: { id: session.data.id, token: "" },
        }}
        accountRole={slug}
        leave={() => {
          if (!signOut.isPending) signOut.mutate();
        }}
      />
    </>
  );
}

const workspaceKey = "tomato-evaluation-workspace";
function App() {
  const [pendingKey, setPendingKey] = useState("");
  const [session, saveSession] = useState<Session | null>(() => {
    try {
      const raw = sessionStorage.getItem(workspaceKey);
      return raw ? (JSON.parse(raw) as Session) : null;
    } catch {
      return null;
    }
  });
  function setSession(next: Session | null) {
    setPendingKey("");
    saveSession(next);
    try {
      if (next) sessionStorage.setItem(workspaceKey, JSON.stringify(next));
      else sessionStorage.removeItem(workspaceKey);
    } catch {
      /* Session remains available until this tab reloads. */
    }
  }
  const navigate = useNavigate();
  function leave() {
    queryClient.clear();
    setSession(null);
    navigate("/evaluation");
  }
  return (
    <Routes>
      <Route path="/" element={<Home brand={<Brand />} />} />
      <Route
        path="/evaluation"
        element={
          <Evaluation
            session={session}
            setSession={setSession}
            showKey={setPendingKey}
          />
        }
      />
      {(Object.keys(accountRoles) as AccountRole[]).map((slug) => (
        <Route key={slug} path={slug}>
          <Route
            index
            element={
              slug === "admin" ? (
                <AccountForm brand={<Brand />} slug="admin" register={false} />
              ) : (
                <Navigate to="login" replace />
              )
            }
          />
          <Route
            path="login"
            element={
              <AccountForm
                key={slug + "login"}
                brand={<Brand />}
                slug={slug}
                register={false}
              />
            }
          />
          <Route
            path="register"
            element={
              <AccountForm
                key={slug + "register"}
                brand={<Brand />}
                slug={slug}
                register
              />
            }
          />
          <Route path="dashboard" element={<AccountDashboard slug={slug} />} />
        </Route>
      ))}
      <Route
        path="/workspace"
        element={
          <Navigate
            to={
              session
                ? "/workspace/" +
                  (isDemo(session)
                    ? "customer"
                    : session.identity.role.toLowerCase())
                : "/evaluation"
            }
            replace
          />
        }
      />
      <Route
        path="/workspace/admin"
        element={<Navigate to="/workspace/operations" replace />}
      />
      <Route
        path="/workspace/:role"
        element={
          session ? (
            <>
              <WorkspaceShell
                session={session}
                leave={leave}
                replaceDemo={(demo) => setSession({ demo })}
              />
              {pendingKey && isDemo(session) && (
                <WorkspaceKeyDialog
                  value={pendingKey}
                  dismiss={() => setPendingKey("")}
                />
              )}
            </>
          ) : (
            <Navigate to="/evaluation" replace />
          )
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </QueryClientProvider>,
);
