import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Bike,
  ChefHat,
  FlaskConical,
  LocateFixed,
  ShoppingBag,
  ShieldCheck,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, type Identity } from "./api";
import { Button } from "./components/ui/button";
import { ErrorNote } from "./ui";

const publicRoles = {
  customer: {
    label: "Customer",
    role: "CUSTOMER",
    icon: ShoppingBag,
    detail: "Order a meal and track its delivery live.",
    action: "Continue as customer",
  },
  rider: {
    label: "Rider",
    role: "RIDER",
    icon: Bike,
    detail: "Go online, accept offers and manage your deliveries.",
    action: "Continue as rider",
  },
  restaurant: {
    label: "Restaurant",
    role: "RESTAURANT",
    icon: ChefHat,
    detail: "Manage incoming orders and coordinate kitchen pickups.",
    action: "Continue as restaurant",
  },
} as const;
export const accountRoles = {
  ...publicRoles,
  admin: {
    label: "Admin",
    role: "ADMIN",
    icon: ShieldCheck,
    detail:
      "Monitor production orders, kitchen activity and rider assignments.",
  },
} as const;
export type AccountRole = keyof typeof accountRoles;

const entries = [
  {
    slug: "evaluation",
    label: "Evaluation Demo",
    icon: FlaskConical,
    detail:
      "Run a guided delivery or explore all four roles in an isolated workspace.",
    action: "Explore the demo",
  },
  ...Object.entries(publicRoles).map(([slug, role]) => ({ ...role, slug })),
];

export function Home({ brand }: { brand: ReactNode }) {
  return (
    <div className="entry-page">
      <header className="entry-nav">{brand}</header>
      <main className="entry-main">
        <div className="entry-intro">
          <h1>
            From kitchen
            <br />
            to doorstep<span>.</span>
          </h1>
          <p>
            Tomato Live connects customers, kitchens and riders, with live
            updates at every handoff.
          </p>
        </div>
        <nav className="entry-grid" aria-label="Choose your workspace">
          {entries.map(({ slug, label, icon: Icon, detail, action }) => (
            <Link
              className="entry-card"
              key={slug}
              to={slug === "evaluation" ? "/evaluation" : "/" + slug + "/login"}
            >
              <Icon size={26} aria-hidden />
              <h2>{label}</h2>
              <p>{detail}</p>
              <span>
                {action}
                <ArrowRight size={17} aria-hidden />
              </span>
            </Link>
          ))}
        </nav>
      </main>
    </div>
  );
}

export function AccountForm({
  slug,
  register,
  brand,
}: {
  slug: AccountRole;
  register: boolean;
  brand: ReactNode;
}) {
  const config = accountRoles[slug];
  const registration = useQuery({
    queryKey: ["admin-registration"],
    enabled: slug === "admin" && register,
    queryFn: ({ signal }) =>
      api<{ setup: boolean }>("/admin/registration", { signal }),
    gcTime: 0,
  });
  const setup = registration.data?.setup;
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [validation, setValidation] = useState("");
  const latitude = useRef<HTMLInputElement>(null);
  const longitude = useRef<HTMLInputElement>(null);
  const lookup = useRef(0);
  const [locating, setLocating] = useState(false);
  const [locationNote, setLocationNote] = useState("");

  function manualEdit() {
    // A delayed permission response must never replace a manual edit.
    lookup.current++;
    setLocating(false);
    setLocationNote("");
  }

  function locate() {
    const request = ++lookup.current;
    function fail(reason: string) {
      if (request !== lookup.current) return;
      setLocating(false);
      setLocationNote(reason + " You can enter coordinates manually.");
    }
    if (!navigator.geolocation || !window.isSecureContext) {
      fail("Location access is unavailable in this browser.");
      return;
    }
    setLocating(true);
    setLocationNote(
      "Allow location access in your browser, or enter coordinates below.",
    );
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (
          request !== lookup.current ||
          !latitude.current ||
          !longitude.current
        )
          return;
        if (
          !Number.isFinite(coords.latitude) ||
          !Number.isFinite(coords.longitude) ||
          Math.abs(coords.latitude) > 85.05112878 ||
          Math.abs(coords.longitude) > 180
        ) {
          fail("This location is outside the supported range.");
          return;
        }
        latitude.current.value = String(coords.latitude);
        longitude.current.value = String(coords.longitude);
        setLocating(false);
        setLocationNote(
          "Location filled in. Estimated accuracy is " +
            Math.ceil(coords.accuracy) +
            " m. Check the coordinates before signing up.",
        );
      },
      (error) =>
        fail(
          error.code === 1
            ? "Location access was blocked. Enable it in your browser to try again."
            : error.code === 3
              ? "Location lookup timed out. Try again."
              : "Your device could not find your location.",
        ),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }
  const action = useMutation({
    mutationFn: (body: object) =>
      api<Identity>(
        register
          ? slug === "admin"
            ? "/admin/register"
            : "/auth/register"
          : "/auth/login",
        {
          method: "POST",
          body,
        },
      ),
    onSuccess: (session) => {
      cache.clear();
      cache.setQueryData(["account-session"], session);
      navigate("/" + slug + "/dashboard", { replace: true });
    },
  });
  return (
    <div className="entry-page">
      <header className="entry-nav">
        {brand}
        <Link to="/" className="text-link">
          <ArrowLeft size={16} /> All workspaces
        </Link>
      </header>
      <main className="account-layout">
        <section className="account-intro">
          <config.icon size={36} aria-hidden />
          <h1>{config.label}</h1>
          <p>{config.detail}</p>
        </section>
        <section className="account-card" aria-labelledby="account-title">
          <h2 id="account-title">
            {slug === "admin"
              ? register
                ? setup
                  ? "Set up owner account"
                  : "Admin sign-up"
                : "Admin sign-in"
              : register
                ? "Create your account"
                : "Sign in"}
          </h2>
          <form
            className="column"
            onSubmit={(event) => {
              event.preventDefault();
              if (locating || action.isPending) return;
              const data = new FormData(event.currentTarget);
              const password = String(data.get("password"));
              if (new TextEncoder().encode(password).length > 72) {
                setValidation("The password must fit within 72 UTF-8 bytes.");
                return;
              }
              setValidation("");
              action.mutate({
                role: config.role,
                email: String(data.get("email")),
                password,
                ...(register
                  ? {
                      displayName: String(data.get("name")),
                      ...(slug === "admin"
                        ? { invitation: String(data.get("invitation")) }
                        : {
                            location: {
                              lat: Number(data.get("lat")),
                              lng: Number(data.get("lng")),
                            },
                          }),
                    }
                  : {}),
              });
            }}
          >
            {register && (
              <label>
                {slug === "restaurant" ? "Restaurant name" : "Name"}
                <input
                  name="name"
                  autoComplete={slug === "restaurant" ? "organization" : "name"}
                  required
                  minLength={2}
                  maxLength={100}
                />
              </label>
            )}
            <label>
              Email address
              <input
                name="email"
                type="email"
                autoComplete="email"
                required
                maxLength={254}
              />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete={register ? "new-password" : "current-password"}
                required
                minLength={register ? 12 : undefined}
              />
            </label>
            {register && (
              <>
                <p className="fine muted">
                  Use at least 12 characters for your password.
                </p>
                {slug === "admin" ? (
                  <label>
                    {setup ? "Owner setup code" : "Admin invitation code"}
                    <input
                      type="password"
                      name="invitation"
                      required
                      autoComplete="off"
                      maxLength={1024}
                    />
                    <span className="fine muted">
                      {setup
                        ? "Use the private first-time code supplied by the server operator. This account will manage admin invitations."
                        : "Ask the owner for an invitation for this email. Each code works once and expires in 30 minutes."}
                    </span>
                  </label>
                ) : (
                  <fieldset className="account-location">
                    <legend>
                      {slug === "restaurant"
                        ? "Pickup location"
                        : slug === "rider"
                          ? "Initial rider location"
                          : "Delivery location"}
                    </legend>
                    <Button
                      type="button"
                      className="secondary w-full"
                      onClick={locate}
                      disabled={locating || action.isPending}
                    >
                      <LocateFixed size={17} aria-hidden />
                      {locating
                        ? "Finding your location…"
                        : "Use my current location"}
                    </Button>
                    <p className="fine muted my-2" role="status">
                      {locationNote ||
                        (slug === "restaurant"
                          ? "Use this at the restaurant, or enter the pickup coordinates below."
                          : slug === "customer"
                            ? "Use this at your delivery address, or enter coordinates below."
                            : "Set your starting point once, or enter coordinates below.")}
                    </p>
                    <div className="two-fields" onChange={manualEdit}>
                      <label>
                        Latitude
                        <input
                          ref={latitude}
                          name="lat"
                          type="number"
                          step="any"
                          min={-85.05112878}
                          max={85.05112878}
                          placeholder="28.6139"
                          required
                        />
                      </label>
                      <label>
                        Longitude
                        <input
                          ref={longitude}
                          name="lng"
                          type="number"
                          step="any"
                          min={-180}
                          max={180}
                          placeholder="77.2090"
                          required
                        />
                      </label>
                    </div>
                  </fieldset>
                )}
              </>
            )}
            {validation && (
              <p role="alert" className="error-note">
                {validation}
              </p>
            )}
            <ErrorNote error={action.error} />
            <Button disabled={action.isPending || locating}>
              {action.isPending
                ? "Please wait…"
                : register
                  ? "Create account"
                  : "Sign in"}
              <ArrowRight size={16} />
            </Button>
          </form>
          <p className="fine">
            {register ? "Already registered? " : "New to Tomato Live? "}
            <Link
              className="text-link"
              to={"/" + slug + (register ? "/login" : "/register")}
            >
              {register ? "Sign in" : "Create an account"}
            </Link>
          </p>
        </section>
      </main>
    </div>
  );
}
