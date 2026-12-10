type TrackKind = "audio" | "video";
type TrackSource = "camera" | "microphone" | "screen" | "screen_audio";
type EndListener = (event: { type: "ended"; target: FakeMediaTrack }) => void;

/** Small media double for adapter tests. Browser permission prompts stay in smoke tests. */
export class FakeMediaTrack {
  readonly id: string;
  readonly kind: TrackKind;
  readonly source: TrackSource;
  readonly label: string;
  enabled = true;
  muted = false;
  readyState: "live" | "ended" = "live";
  onended: EndListener | null = null;
  readonly #listeners = new Set<EndListener>();

  constructor(id: string, source: TrackSource) {
    this.id = id;
    this.source = source;
    this.kind = source === "microphone" || source === "screen_audio" ? "audio" : "video";
    this.label = `Fake ${source}`;
  }

  addEventListener(type: "ended", listener: EndListener): void {
    if (type === "ended") this.#listeners.add(listener);
  }

  removeEventListener(type: "ended", listener: EndListener): void {
    if (type === "ended") this.#listeners.delete(listener);
  }

  stop(): void {
    if (this.readyState === "ended") return;
    this.readyState = "ended";
  }

  /** Simulates browser/system UI ending a track, which dispatches `ended`. */
  endExternally(): void {
    if (this.readyState === "ended") return;
    this.readyState = "ended";
    const event = { type: "ended" as const, target: this };
    this.onended?.(event);
    for (const listener of this.#listeners) listener(event);
  }
}

export class FakeMediaStream {
  readonly id: string;
  readonly #tracks: FakeMediaTrack[];

  constructor(id: string, tracks: FakeMediaTrack[]) {
    this.id = id;
    this.#tracks = [...tracks];
  }

  getTracks(): FakeMediaTrack[] { return [...this.#tracks]; }
  getAudioTracks(): FakeMediaTrack[] { return this.#tracks.filter((track) => track.kind === "audio"); }
  getVideoTracks(): FakeMediaTrack[] { return this.#tracks.filter((track) => track.kind === "video"); }
  getTrackById(id: string): FakeMediaTrack | null {
    return this.#tracks.find((track) => track.id === id) ?? null;
  }
}

export class FakeMediaFixture {
  #nextId = 0;
  readonly #streams: FakeMediaStream[] = [];

  #make(sources: TrackSource[]): FakeMediaStream {
    const id = ++this.#nextId;
    const stream = new FakeMediaStream(`fake-stream-${id}`, sources.map((source, index) =>
      new FakeMediaTrack(`fake-track-${id}-${index + 1}`, source)));
    this.#streams.push(stream);
    return stream;
  }

  cameraAndMicrophone(): FakeMediaStream { return this.#make(["camera", "microphone"]); }
  camera(): FakeMediaStream { return this.#make(["camera"]); }
  microphone(): FakeMediaStream { return this.#make(["microphone"]); }
  screen(withAudio = false): FakeMediaStream {
    return this.#make(withAudio ? ["screen", "screen_audio"] : ["screen"]);
  }

  stopAll(): void {
    for (const stream of this.#streams) for (const track of stream.getTracks()) track.stop();
  }
}
