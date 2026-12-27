import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { scenes } from "../src/guided";
import clips from "../src/narration.json";
import { Narrator } from "../src/narrator";

const opening = scenes[0].before[0];

afterEach(() => vi.unstubAllGlobals());

it("ships a distinct MP3 for every line in the live guide", () => {
  const lines = scenes.flatMap((scene) => [...scene.before, ...scene.after]);
  expect(Object.keys(clips)).toEqual(lines);
  const ids = Object.values(clips);
  expect(new Set(ids).size).toBe(lines.length);
  for (const id of ids) {
    const path = new URL("../public/narration/" + id + ".mp3", import.meta.url);
    const file = readFileSync(path);
    expect(file.length, id).toBeGreaterThan(5000);
    expect(file.readUInt16BE() & 0xffe0, id).toBe(0xffe0);
  }
});

function setup() {
  const element = {
    src: "",
    currentTime: 0,
    muted: false,
    playbackRate: 1,
    ended: false,
    play: vi.fn(async () => {}),
    pause: vi.fn(),
    getAttribute: () => element.src,
    removeAttribute: () => {
      element.src = "";
    },
    load: vi.fn(),
  };
  vi.stubGlobal(
    "Audio",
    class {
      constructor() {
        return element;
      }
    },
  );
  const controller = new AbortController();
  return { element, controller, narrator: new Narrator(controller.signal) };
}

it("waits for playback, supports transport controls, and releases audio on abort", async () => {
  const { element, controller, narrator } = setup();
  let ticks = 0;
  const played = await narrator.speak(opening, async () => {
    expect(element.src).toBe("/narration/initialize-before0.mp3");
    if (++ticks === 1) {
      narrator.pause();
      narrator.muted = true;
      narrator.speed = 1.4;
      expect(element.pause).toHaveBeenCalled();
      expect(element.muted).toBe(true);
      expect(element.playbackRate).toBe(1.4);
      narrator.resume();
    }
    if (ticks === 3) element.ended = true;
  });
  expect(played).toBe(true);
  expect(ticks).toBe(3);
  expect(element.play).toHaveBeenCalledTimes(2);
  controller.abort();
  expect(element.src).toBe("");
  expect(element.load).toHaveBeenCalledOnce();
});

it("uses fallback for missing, blocked or stalled audio without repeating a partial line", async () => {
  const { element, narrator } = setup();
  const wait = vi.fn(async () => {});
  expect(await narrator.speak("unscripted", wait)).toBe(false);
  element.play.mockRejectedValueOnce(
    new DOMException("blocked", "NotAllowedError"),
  );
  expect(await narrator.speak(opening, wait)).toBe(false);
  expect(await narrator.speak(scenes[1].before[0], wait)).toBe(false);
  expect(wait.mock.calls.length).toBeLessThan(55);
  element.currentTime = 1;
  expect(await narrator.speak(scenes[2].before[0], wait)).toBe(true);
  narrator.close();
});
