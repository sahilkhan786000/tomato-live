import clips from "./narration.json";

const recordings = new Map(Object.entries(clips));

// Keep a single media element for the run so pause and speed always affect
// the current sentence. There is no server-side synthesis during playback.
export class Narrator {
  private readonly audio = new Audio();
  private failed = false;
  private playing = false;

  constructor(private readonly signal: AbortSignal) {
    this.audio.preload = "auto";
    this.audio.preservesPitch = true;
    this.audio.onerror = () => {
      this.failed = true;
    };
    signal.addEventListener("abort", this.close, { once: true });
  }

  prepare(text: string) {
    const id = recordings.get(text);
    if (!id || this.signal.aborted) return false;
    const path = "/narration/" + id + ".mp3";
    if (this.audio.getAttribute("src") !== path) {
      this.failed = false;
      this.audio.src = path;
    }
    return true;
  }

  set speed(value: number) {
    this.audio.playbackRate = value;
    this.audio.defaultPlaybackRate = value;
  }

  set muted(value: boolean) {
    this.audio.muted = value;
  }

  pause() {
    this.audio.pause();
  }

  resume() {
    if (!this.playing || this.signal.aborted || this.audio.ended) return;
    void this.audio.play().catch((error: DOMException) => {
      // A pause while buffering also rejects the pending play request.
      if (error.name !== "AbortError") this.failed = true;
    });
  }

  async speak(text: string, pauseFor: (ms: number) => Promise<void>) {
    if (!this.prepare(text) || this.failed) return false;
    this.playing = true;
    this.resume();
    try {
      // Stall protection uses the player's clock so a manual pause never
      // consumes the timeout. Never repeat an already audible partial line.
      let position = 0;
      let stalled = 0;
      while (!this.audio.ended && !this.failed && stalled < 4000) {
        await pauseFor(80);
        stalled = this.audio.currentTime > position ? 0 : stalled + 80;
        position = this.audio.currentTime;
      }
      return this.audio.ended || position > 0;
    } finally {
      this.playing = false;
      this.pause();
    }
  }

  close = () => {
    this.signal.removeEventListener("abort", this.close);
    this.playing = false;
    this.audio.onerror = null;
    this.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
  };
}
