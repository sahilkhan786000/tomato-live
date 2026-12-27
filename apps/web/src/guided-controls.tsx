import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Captions,
  MousePointer2,
  Pause,
  Play,
  RotateCcw,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { Demo } from "./api";
import { demoDelay, runGuided, scenes, type DemoEvidence } from "./guided";
import { Button } from "./components/ui/button";
import { ErrorNote } from "./ui";
import { Narrator } from "./narrator";

type Playback = "idle" | "playing" | "paused" | "stopped" | "failed";

const targets: Record<string, string> = {
  order: '[data-demo-focus="order-tracking"] .panel-heading',
  kitchenStatus: '[data-demo-focus="kitchen-orders"] [data-guide="cardStatus"]',
  assignmentStatus:
    '[data-demo-focus="rider-assignments"] [data-guide="cardStatus"]',
  load: ".summary-grid.three > :nth-child(2)",
  acceptOfferTimer: ".offer-row > div",
};

function guideTarget(name: string) {
  return document.querySelector<HTMLElement>(
    targets[name] ??
      '[data-guide="' + name + '"],[data-demo-focus="' + name + '"]',
  );
}

function englishVoices() {
  return (
    window.speechSynthesis
      ?.getVoices()
      .filter((v) => /^en[-_]/i.test(v.lang)) ?? []
  );
}

export function useGuidedPlayer(replaceDemo?: (demo: Demo) => void) {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [state, setState] = useState<Playback>("idle");
  const [index, setIndex] = useState(0);
  const [word, setWord] = useState(-1);
  const [sentence, setSentence] = useState("");
  const [error, setError] = useState<unknown>();
  const [evidence, setEvidence] = useState<DemoEvidence>({});
  const [muted, setMuted] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [speed, setSpeed] = useState(1);
  const options = useRef({ muted, speed });
  const run = useRef<
    { controller: AbortController; task: Promise<void> } | undefined
  >(undefined);
  const paused = useRef(false);
  const restartPending = useRef(false);
  const disposed = useRef(false);
  const speech = window.speechSynthesis;
  const ownsSpeech = useRef(false);
  const active = state === "playing" || state === "paused";
  const step = scenes[index];

  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      run.current?.controller.abort();
      if (ownsSpeech.current) speech?.cancel();
    };
  }, [speech]);

  const pointer = useRef<HTMLDivElement>(null);
  const [voices, setVoices] = useState(englishVoices);
  const preferred = useRef("");
  const narrator = useRef<Narrator | null>(null);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    const update = () => setVoices(englishVoices());
    speech?.addEventListener("voiceschanged", update);
    return () => speech?.removeEventListener("voiceschanged", update);
  }, [speech]);

  function stop() {
    run.current?.controller.abort();
    if (ownsSpeech.current) speech?.cancel();
    paused.current = false;
    setState("stopped");
  }

  function start() {
    if (!replaceDemo || disposed.current || run.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const recording = new Narrator(signal);
    narrator.current = recording;
    recording.speed = options.current.speed;
    recording.muted = options.current.muted;
    if (!preferred.current) recording.prepare(scenes[0].before[0]);
    setFallback(false);
    paused.current = false;
    setEvidence({});
    setSentence("");
    setError(undefined);
    setIndex(0);
    setState("playing");
    async function gate() {
      signal.throwIfAborted();
      while (paused.current) await demoDelay(100, signal);
      signal.throwIfAborted();
    }
    async function pauseFor(ms: number) {
      for (let remaining = ms; remaining > 0.01;) {
        await gate();
        const interval = Math.min(100, remaining / options.current.speed);
        await demoDelay(interval, signal);
        if (!paused.current) remaining -= interval * options.current.speed;
      }
      await gate();
    }
    let current: HTMLElement | null = null;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    function position() {
      const el = pointer.current;
      if (!el || !current?.isConnected) return;
      const rect = current.getBoundingClientRect();
      const x =
        rect.left + rect.width * (current.matches("button") ? 0.75 : 0.82);
      const y = rect.top + Math.min(rect.height * 0.64, 100);
      el.style.transform = "translate3d(" + x + "px," + y + "px,0)";
    }
    function release() {
      current?.classList.remove("guided-highlight");
      current = null;
      pointer.current?.classList.remove("pressing");
    }
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    // Only the API driver submits actions. The pointer never dispatches a second click.
    async function point(name: string, click = false) {
      await gate();
      let target = guideTarget(name);
      for (let n = 0; !target && n < 12; n++) {
        await pauseFor(100);
        target = guideTarget(name);
      }
      if (!target) return;
      release();
      current = target;
      current.classList.add("guided-highlight");
      const rect = current.getBoundingClientRect();
      const bottom =
        document.querySelector(".guided-player")?.getBoundingClientRect().top ??
        innerHeight;
      const center = rect.top + Math.min(rect.height / 2, 140);
      if (center < 125 || center > bottom - 90) {
        window.scrollBy({
          top: center - Math.max(140, bottom * 0.46),
          behavior: reduced ? "instant" : "smooth",
        });
      }
      position();
      pointer.current?.setAttribute("data-target", name);
      await pauseFor(850);
      position();
      if (click) {
        pointer.current?.classList.add("pressing");
        await pauseFor(390);
      }
      await gate();
    }
    const task = runGuided({
      point,
      signal,
      gate,
      pauseFor,
      show: async (next) => {
        setIndex(next);
        setWord(-1);
        setSentence("");
        setEvidence((previous) => ({ ...previous, note: undefined }));
        const scene = scenes[next];
        if (!preferred.current) recording.prepare(scene.before[0]);
        navigate("/workspace/" + scene.role);
        release();
        pointer.current?.removeAttribute("data-target");
        await pauseFor(350);
        const intro: Record<string, string> = {
          checkout: "total",
          payment: "paid",
          acceptOrder: "kitchenStatus",
          ready: "ready",
          acceptOffer: "acceptOfferTimer",
          track: "eta",
          support: "question",
          deliver: "deliver",
        };
        await point(intro[scene.id] ?? scene.focus);
      },
      narrate: async (lines) => {
        for (const text of lines) {
          await gate();
          setWord(-1);
          setSentence(text);
          const readingTime = Math.max(3200, text.split(/\s+/).length * 410);
          if (!preferred.current && !options.current.muted) {
            const played = await recording.speak(text, pauseFor);
            setFallback(!played);
            if (played) {
              await pauseFor(text.endsWith("?") ? 580 : 340);
              continue;
            }
          }
          const available = englishVoices();
          const voice =
            available.find((v) => v.voiceURI === preferred.current) ??
            available.find((v) => /natural|neural|enhanced/i.test(v.name)) ??
            available.find((v) => v.default) ??
            available.find((v) => v.localService) ??
            available[0];
          if (
            !options.current.muted &&
            voice &&
            typeof SpeechSynthesisUtterance !== "undefined"
          ) {
            const line = new SpeechSynthesisUtterance(text);
            line.voice = voice;
            line.lang = voice.lang;
            const curious = text.endsWith("?");
            const upbeat =
              text.includes("!") ||
              /^(There we go|Now|So,|And there)/.test(text);
            line.rate =
              (curious ? 0.92 : upbeat ? 0.99 : 0.95) * options.current.speed;
            line.pitch = curious ? 1.13 : upbeat ? 1.07 : 1;
            line.onboundary = (event) => {
              if (!signal.aborted && event.name === "word")
                setWord(event.charIndex);
            };
            line.onend = line.onerror = () => {
              ownsSpeech.current = false;
            };
            ownsSpeech.current = true;
            try {
              speech.speak(line);
              await pauseFor(readingTime);
              // Bound a stalled speech engine, excluding time spent paused.
              for (
                let extra = 0;
                ownsSpeech.current &&
                !options.current.muted &&
                extra < readingTime + 5000;
                extra += 100
              ) {
                await pauseFor(100);
              }
            } finally {
              line.onend = line.onerror = line.onboundary = null;
              if (ownsSpeech.current) speech.cancel();
              ownsSpeech.current = false;
            }
          } else {
            await pauseFor(readingTime);
          }
          setWord(-1);
          await pauseFor(text.endsWith("?") ? 650 : 380);
        }
      },
      setWorkspace: replaceDemo,
      refresh: () =>
        Promise.all([
          cache.invalidateQueries({ queryKey: ["workspace"] }),
          cache.invalidateQueries({ queryKey: ["operations"] }),
        ]),
      evidence: (next) => setEvidence((previous) => ({ ...previous, ...next })),
    })
      .then(() => {
        if (!signal.aborted) setState("idle");
      })
      .catch((failure) => {
        if (!signal.aborted) {
          setError(failure);
          setState("failed");
        }
      })
      .finally(() => {
        release();
        if (!signal.aborted) recording.close();
        narrator.current = null;
        window.removeEventListener("scroll", position, true);
        window.removeEventListener("resize", position);
        if (ownsSpeech.current) speech?.cancel();
        ownsSpeech.current = false;
        if (run.current?.controller === controller) run.current = undefined;
      });
    run.current = { controller, task };
  }

  async function restart() {
    if (restartPending.current) return;
    restartPending.current = true;
    try {
      const current = run.current;
      if (current) {
        stop();
        await current.task;
      }
      start();
    } finally {
      restartPending.current = false;
    }
  }

  function togglePause() {
    paused.current = !paused.current;
    if (paused.current) narrator.current?.pause();
    else narrator.current?.resume();
    if (ownsSpeech.current) {
      if (paused.current) speech?.pause();
      else speech?.resume();
    }
    setState(paused.current ? "paused" : "playing");
  }

  let cursor = 0;
  const caption = sentence.split(/(\s+)/).map((part) => {
    const begin = cursor;
    cursor += part.length;
    return begin <= word && word < cursor && part.trim() ? (
      <mark key={begin}>{part}</mark>
    ) : (
      part
    );
  });
  const controls = replaceDemo && (
    <>
      {state === "idle" ? (
        <Button onClick={start}>
          <Play size={16} /> Start Guided Live Demo
        </Button>
      ) : (
        <div className="guided-player" aria-label="Guided Live Demo">
          <div className="guided-progress">
            <small>
              {active
                ? "Step " + (index + 1) + " of " + scenes.length
                : state === "failed"
                  ? "Demo interrupted"
                  : "Demo stopped"}
            </small>
            <progress
              aria-label="Demo progress"
              value={index + 1}
              max={scenes.length}
            />
          </div>
          <strong>{step.title}</strong>
          {evidence.note && <p role="status">{evidence.note}</p>}
          <ErrorNote error={error} />
          <div className="row wrap guided-actions">
            {active ? (
              <Button className="secondary" onClick={togglePause}>
                {state === "paused" ? <Play size={15} /> : <Pause size={15} />}{" "}
                {state === "paused" ? "Resume" : "Pause"}
              </Button>
            ) : (
              <Button onClick={() => void restart()}>
                <Play size={15} /> Play
              </Button>
            )}
            {!active && (
              <Button
                className="secondary"
                aria-label="Dismiss demo player"
                onClick={() => setState("idle")}
              >
                <X size={16} />
              </Button>
            )}
            <Button
              className="secondary"
              aria-label="Restart demo"
              title="Restart with a new workspace"
              onClick={() => void restart()}
            >
              <RotateCcw size={16} />
            </Button>
            {active && (
              <Button
                className="secondary"
                aria-label="Stop demo"
                onClick={stop}
              >
                <Square size={15} />
              </Button>
            )}
            <Button
              className="secondary"
              aria-label={muted ? "Unmute narration" : "Mute narration"}
              aria-pressed={muted}
              onClick={() => {
                options.current.muted = !muted;
                if (narrator.current) narrator.current.muted = !muted;
                if (!muted && ownsSpeech.current) {
                  speech?.cancel();
                  ownsSpeech.current = false;
                  setWord(-1);
                }
                setMuted(!muted);
              }}
            >
              {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </Button>
            <Button
              className="secondary"
              aria-pressed={captions}
              aria-label="Show subtitles"
              onClick={() => setCaptions((v) => !v)}
            >
              <Captions size={16} />
            </Button>
            <select
              aria-label="Playback speed"
              value={speed}
              onChange={(event) => {
                const value = Number(event.target.value);
                options.current.speed = value;
                if (narrator.current) narrator.current.speed = value;
                setSpeed(value);
              }}
            >
              <option value={0.8}>0.8×</option>
              <option value={1}>1×</option>
              <option value={1.4}>1.4×</option>
            </select>
          </div>
          {active && fallback && (
            <small role="status">
              Recording unavailable. Using browser narration or captions.
            </small>
          )}
          {active && (
            <label className="guide-voice">
              Voice
              <select
                aria-label="Narrator voice"
                defaultValue={preferred.current}
                onChange={(event) => {
                  preferred.current = event.target.value;
                  setFallback(false);
                }}
              >
                <option value="">Chatterbox · English (female)</option>
                {voices.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {active && (
        <div className="guide-pointer" ref={pointer} aria-hidden="true">
          <MousePointer2
            size={32}
            fill="#251b18"
            color="white"
            strokeWidth={1.6}
          />
        </div>
      )}
      {active && captions && sentence && (
        <p className="guided-captions" aria-live="polite" aria-atomic="true">
          {caption}
        </p>
      )}
    </>
  );
  return { active, evidence, controls };
}
