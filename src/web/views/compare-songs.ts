/**
 * Compare songs: the popup for 2 to 6 Qobuz songs (from the tray or a
 * playlist's selection). Each song is fetched whole at the best format Qobuz
 * has, decoded at its own rate and handed to the analysis worker; then only
 * the results and a copy decoded at the playback rate are kept. One song at a
 * time, so a 24/192 song's 460 MB of samples are never held twice. DOM glue;
 * the measurements, verdicts and drawing are in src/ui/audio-analysis/.
 */

import { fetchAudio, playerConfig, playerTicket, type Track } from "../api.js";
import { openDialog } from "../dialog.js";
import { el } from "../dom.js";
import { endPreview } from "../player/preview-player.js";
import { pauseForInterruption } from "../player/engine.js";
import { titleOf } from "../tracks.js";
import type { DifferenceResult, SongAnalysis } from "../../ui/audio-analysis/analyse.js";
import { readFlacInfo, type FlacInfo } from "../../ui/audio-analysis/flac-info.js";
import { abxAnswer, abxCurrent, abxScore, compareKey, levelGains, startAbx, type AbxState } from "../../ui/audio-analysis/listening.js";
import { SONG_COLOURS } from "../../ui/audio-analysis/plot.js";
import { bitIdenticalGroups, verdicts } from "../../ui/audio-analysis/verdicts.js";
import { MAX_COMPARE } from "../../ui/player/compare-tray.js";
import { formatTime } from "../../ui/player/controls.js";
import { playable } from "../../ui/player/playable.js";
import { AnalysisWorker, channelsOf, decodeAt, exactBuffer, kHz, monoHead } from "./compare-audio.js";
import { make, SongCard } from "./compare-card.js";
import { drawAverages, spectrogramChart, type SpectrogramChart } from "./compare-charts.js";
import { Listening, type Playable } from "./compare-listen.js";

const ABX_TRIALS = 16;
/** How much of each song's start the alignment looks at (findOffset uses 30 s and ±5 s). */
const HEAD_SECONDS = 36;

interface Song {
  track: Track;
  card: SongCard;
  colour: string;
  info?: FlacInfo;
  analysis?: SongAnalysis;
  listen?: Playable;
}

/* ---- The popup ----------------------------------------------------------- */

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

class Session {
  private closed = false;
  private readonly abort = new AbortController();
  private readonly worker = new AnalysisWorker();
  readonly songs: Song[];
  readonly listening: Listening;
  private gains: number[] = [];
  private reference: Float32Array | undefined;
  private timer: ReturnType<typeof setInterval>;
  private seeking = false;
  private abx: { a: number; b: number; state: AbxState } | undefined;
  private difference: AudioBuffer | undefined;
  private preview = { start: 30, length: 10 };

  private diffChart: SpectrogramChart | undefined;

  /** Gives the player back on close; set once the session exists (so a failed start never leaves it paused). */
  resume: () => void = () => undefined;

  constructor(
    tracks: Track[],
    /** Said with the outcome: songs left out. */
    private readonly note: string,
  ) {
    this.songs = tracks.map((track, i) => {
      const colour = SONG_COLOURS[i % SONG_COLOURS.length]!;
      return { track, colour, card: new SongCard(track, i, colour) };
    });
    this.listening = new Listening(
      () => this.songs.map((s) => s.listen),
      (i, matched) => (matched || el<HTMLInputElement>("cs-level").checked ? (this.gains[i] ?? 1) : 1),
    );
    this.listening.onChange(() => this.showListening());
    el("cs-songs").replaceChildren(...this.songs.map((s) => s.card.root));
    this.songs.forEach((song, i) => {
      song.card.play.addEventListener("click", () => {
        if (this.listening.playingIndex() === i) this.listening.stop();
        else this.listening.play(i);
      });
      song.card.preview.addEventListener("click", () => this.listening.preview(i, this.preview.start, this.preview.length));
    });
    // Nothing of the last session may show: its curves, legend, difference or enabled buttons.
    resetPanels();
    this.drawAverages();
    this.fillPickers();
    el("cs-rate").textContent = kHz(this.listening.context.sampleRate);
    this.showListening();
    this.timer = setInterval(() => this.showTime(), 200);
    void playerConfig()
      .then((c) => (this.preview = { start: c.previewStartSeconds, length: c.previewLengthSeconds }))
      .catch(() => undefined);
  }

  /** Analyse the songs one after another. */
  async run(): Promise<void> {
    const started = performance.now();
    for (const [i, song] of this.songs.entries()) {
      if (this.closed) return;
      this.status(`Analysing song ${i + 1} of ${this.songs.length}…`);
      try {
        await this.analyseOne(song);
      } catch (error) {
        if (this.closed) return;
        song.card.fail(error instanceof Error ? error.message : "This song could not be analysed");
      }
    }
    if (this.closed) return;
    const done = this.songs.filter((s) => s.analysis !== undefined).length;
    const failed = this.songs.length - done;
    this.status(
      `${done} of ${this.songs.length} songs analysed in ${seconds(performance.now() - started)}` +
        (failed > 0 ? `; ${failed} could not be` : "") +
        (this.note !== "" ? `. ${this.note}` : ""),
    );
  }

  private async analyseOne(song: Song): Promise<void> {
    const card = song.card;
    const t0 = performance.now();
    card.step("Asking Qobuz for its best format");
    const ticket = await playerTicket(song.track.id, true);
    if (this.closed) return;
    card.format(ticket.format);
    let bytes: Uint8Array | undefined = await fetchAudio(
      ticket.url,
      (received, total) =>
        card.step(
          total > 0 ? `Downloading ${Math.round((received / total) * 100)} %` : `Downloading ${(received / 1e6).toFixed(0)} MB`,
          total > 0 ? received / total : undefined,
        ),
      this.abort.signal,
    );
    if (this.closed) return;
    const t1 = performance.now();
    const info = readFlacInfo(bytes);
    if (info !== undefined) song.info = info;
    const rate = info?.sampleRate ?? Math.round((ticket.format.samplingRate ?? 44.1) * 1000);
    const bits = info?.bitsPerSample ?? ticket.format.bitDepth ?? 16;
    card.step(`Decoding at ${kHz(rate)}`);
    let full: AudioBuffer | undefined = await decodeAt(bytes, rate, info?.channels ?? 2);
    if (this.closed) return;
    const t2 = performance.now();
    // Hand the samples over and let go of them here: the worker holds the only copy.
    // (If the browser refuses the transfer, they are copied; nothing here keeps them meanwhile.)
    let channels: Float32Array[] | undefined = channelsOf(full);
    const analysed = this.worker
      .send(
        { kind: "analyse", channels, sampleRate: full.sampleRate, claimedBits: bits },
        channels.map((c) => c.buffer).filter((b): b is ArrayBuffer => b instanceof ArrayBuffer),
        (step) => card.step(step),
      )
      // Handled at once, so a failure while the listening copy decodes is not reported as unhandled.
      .then(
        (reply) => ({ reply }),
        (error: unknown) => ({ error }),
      );
    channels = undefined;
    full = undefined;
    // Meanwhile, the copy to listen to, at the playback rate.
    const listenCopy = await this.listening.context.decodeAudioData(exactBuffer(bytes)).catch(() => undefined);
    bytes = undefined;
    const outcome = await analysed;
    if (this.closed) return;
    if ("error" in outcome) throw outcome.error;
    const reply = outcome.reply;
    if (reply.kind !== "analysed") return;
    const t3 = performance.now();
    song.analysis = reply.analysis;
    const said = verdicts(reply.analysis, { claimedRate: info?.sampleRate ?? rate, claimedBits: bits });
    card.fill(
      reply.analysis,
      said,
      song.colour,
      () => el<HTMLInputElement>("cs-log").checked,
      `Downloaded in ${seconds(t1 - t0)}, decoded in ${seconds(t2 - t1)}, measured in ${seconds(t3 - t2)}` +
        (listenCopy === undefined ? ". It cannot be played here: the browser could not decode a copy to listen to." : ""),
    );
    this.afterSong();
    if (listenCopy === undefined) return;
    // Lined up with the first song before it can be switched to.
    const offset = await this.offsetOf(listenCopy);
    if (this.closed) return;
    song.listen = { buffer: listenCopy, offset };
    card.listenable();
    this.afterSong();
  }

  /** Seconds by which a song lags the reference (the first one that could be played). */
  private async offsetOf(buffer: AudioBuffer): Promise<number> {
    const head = monoHead(buffer, HEAD_SECONDS);
    if (this.reference === undefined) {
      this.reference = head;
      return 0;
    }
    const reply = await this.worker
      .send({ kind: "offset", a: this.reference, b: head, sampleRate: buffer.sampleRate }, [head.buffer])
      .catch(() => undefined);
    return reply?.kind === "offset" ? reply.offset / buffer.sampleRate : 0;
  }

  private afterSong(): void {
    const md5s = this.songs.map((s) => (s.analysis !== undefined ? (s.info?.md5 ?? "") : ""));
    const groups = bitIdenticalGroups(md5s);
    this.songs.forEach((s, i) => s.card.sameAs(groups.find((g) => g.includes(i))?.filter((j) => j !== i) ?? []));
    this.gains = levelGains(this.songs.map((s) => s.analysis?.loudness.integratedLufs));
    this.listening.refreshGain();
    this.drawAverages();
    this.fillPickers();
    this.showListening();
  }

  drawAverages(): void {
    const shown = this.songs
      .map((s, i) => ({ s, i }))
      .filter((x): x is { s: Song & { analysis: SongAnalysis }; i: number } => x.s.analysis !== undefined);
    drawAverages(
      el<HTMLCanvasElement>("cs-average"),
      shown.map(({ s }) => ({ average: s.analysis.average, colour: s.colour })),
    );
    el("cs-legend").replaceChildren(
      ...shown.map(({ s, i }) => {
        const item = make("span", "cs-legend-item", `${i + 1} ${titleOf(s.track)}`);
        item.style.setProperty("--song", s.colour);
        return item;
      }),
    );
  }

  redraw(): void {
    for (const s of this.songs) s.card.redraw();
    this.drawAverages();
    this.diffChart?.draw();
  }

  private listenable(): number[] {
    return this.songs.flatMap((s, i) => (s.listen !== undefined ? [i] : []));
  }

  private fillPickers(): void {
    const options = this.listenable();
    for (const [id, pick] of [
      ["cs-diff-a", 0],
      ["cs-diff-b", 1],
      ["cs-abx-a", 0],
      ["cs-abx-b", 1],
    ] as const) {
      const select = el<HTMLSelectElement>(id);
      // Kept when the user chose it; otherwise A is the first song and B the second.
      const before = select.dataset["chosen"] === "true" ? select.value : "";
      select.replaceChildren(
        ...options.map((i) => {
          const option = make("option", undefined, `${i + 1} ${titleOf(this.songs[i]!.track)}`);
          option.value = String(i);
          return option;
        }),
      );
      select.value = before !== "" && options.includes(Number(before)) ? before : String(options[pick] ?? options[0] ?? "");
    }
    el<HTMLButtonElement>("cs-diff-run").disabled = options.length < 2;
    el<HTMLButtonElement>("cs-abx-start").disabled = options.length < 2;
  }

  private status(text: string): void {
    el("cs-status").textContent = text;
  }

  /* -- Listening -- */

  /** Space: stop, or play the last song played (else the first that can) from where things are. */
  toggle(): void {
    const first = this.listenable()[0];
    if (first === undefined && !this.listening.isPlaying()) return;
    this.listening.toggle(first ?? 0);
  }

  key(index: number): void {
    if (this.songs[index]?.listen === undefined) return;
    this.listening.play(index);
  }

  private showListening(): void {
    const playing = this.listening.playingIndex();
    this.songs.forEach((s, i) => s.card.playing(playing === i));
    el<HTMLButtonElement>("cs-stop").disabled = !this.listening.isPlaying();
    const seek = el<HTMLInputElement>("cs-seek");
    seek.max = String(Math.max(1, this.listening.length()));
    this.showTime();
  }

  private showTime(): void {
    const at = this.listening.position();
    if (!this.seeking) el<HTMLInputElement>("cs-seek").value = String(at);
    el("cs-time").textContent = `${formatTime(Math.max(0, at))} / ${formatTime(this.listening.length())}`;
  }

  seekInput(): void {
    this.seeking = true;
    el("cs-time").textContent = `${formatTime(Number(el<HTMLInputElement>("cs-seek").value))} / ${formatTime(this.listening.length())}`;
  }

  seekChange(): void {
    this.seeking = false;
    this.listening.seek(Number(el<HTMLInputElement>("cs-seek").value));
  }

  /* -- Difference -- */

  async subtract(): Promise<void> {
    const a = Number(el<HTMLSelectElement>("cs-diff-a").value);
    const b = Number(el<HTMLSelectElement>("cs-diff-b").value);
    const result = el("cs-diff-result");
    const songA = this.songs[a];
    const songB = this.songs[b];
    if (songA?.listen === undefined || songB?.listen === undefined) return;
    if (a === b) {
      result.textContent = "Choose two different songs.";
      return;
    }
    const button = el<HTMLButtonElement>("cs-diff-run");
    button.disabled = true;
    result.textContent = "Subtracting…";
    try {
      const reply = await this.worker.send({
        kind: "difference",
        a: channelsOf(songA.listen.buffer),
        b: channelsOf(songB.listen.buffer),
        sampleRate: this.listening.context.sampleRate,
        lufsA: songA.analysis?.loudness.integratedLufs ?? Number.NaN,
        lufsB: songB.analysis?.loudness.integratedLufs ?? Number.NaN,
      });
      if (this.closed || reply.kind !== "difference") return;
      this.showDifference(reply.result, a, b);
    } catch (error) {
      if (!this.closed) result.textContent = error instanceof Error ? error.message : "The difference could not be worked out";
    } finally {
      button.disabled = false;
    }
  }

  private showDifference(r: DifferenceResult, a: number, b: number): void {
    const length = r.channels.reduce((m, c) => Math.max(m, c.length), 0);
    if (length > 0) {
      const buffer = this.listening.context.createBuffer(r.channels.length, length, r.sampleRate);
      r.channels.forEach((c, i) => buffer.copyToChannel(c as Float32Array<ArrayBuffer>, i));
      this.difference = buffer;
    } else {
      this.difference = undefined;
    }
    const ms = Math.round((Math.abs(r.offset) / r.sampleRate) * 1000);
    const gainDb = 20 * Math.log10(r.gainB);
    const level =
      r.residualDb <= -140
        ? "Nothing remains: the difference is below -140 dB."
        : `The difference is ${r.residualDb.toFixed(1)} dB relative to ${a + 1}.`;
    const lined =
      r.offset === 0 ? `${b + 1} lines up with ${a + 1} as it is` : `${b + 1} starts ${ms} ms ${r.offset > 0 ? "later" : "earlier"} than ${a + 1}`;
    const matched = Math.abs(gainDb) < 0.05 ? "needed no level change" : `was ${gainDb > 0 ? "raised" : "lowered"} by ${Math.abs(gainDb).toFixed(1)} dB to match`;
    el("cs-diff-result").textContent = `${a + 1} − ${b + 1}: ${level} ${lined}, and ${matched}. Over the ${formatTime(length / r.sampleRate)} they share.`;
    el("cs-diff-view").hidden = false;
    el<HTMLButtonElement>("cs-diff-play").disabled = this.difference === undefined;
    // A fresh canvas, so the last difference's zoom handlers go with the old one.
    const old = el<HTMLCanvasElement>("cs-diff-canvas");
    const canvas = old.cloneNode() as HTMLCanvasElement;
    old.replaceWith(canvas);
    this.diffChart = spectrogramChart(canvas, r.spectrogram, el("cs-diff-caption"), () => el<HTMLInputElement>("cs-log").checked);
    this.diffChart.draw();
  }

  playDifference(): void {
    if (this.difference !== undefined) this.listening.playBuffer(this.difference);
  }

  /* -- ABX -- */

  startAbx(): void {
    const a = Number(el<HTMLSelectElement>("cs-abx-a").value);
    const b = Number(el<HTMLSelectElement>("cs-abx-b").value);
    if (a === b || this.songs[a]?.listen === undefined || this.songs[b]?.listen === undefined) {
      el("cs-abx-result").textContent = "Choose two different songs.";
      return;
    }
    this.abx = { a, b, state: startAbx(ABX_TRIALS, Math.random) };
    el("cs-abx-result").textContent = "";
    el("cs-abx-run").hidden = false;
    el<HTMLButtonElement>("cs-abx-start").textContent = "Start again";
    this.showAbx();
  }

  abxPlay(which: "A" | "B" | "X"): void {
    const run = this.abx;
    if (run === undefined) return;
    const x = abxCurrent(run.state);
    if (which === "X" && x === undefined) return;
    const pick = which === "X" ? x : which;
    // Always level-matched: otherwise the louder one gives itself away.
    this.listening.play(pick === "A" ? run.a : run.b, { hidden: which === "X", matched: true });
  }

  abxSay(choice: "A" | "B"): void {
    const run = this.abx;
    if (run === undefined) return;
    run.state = abxAnswer(run.state, choice);
    this.showAbx();
  }

  private showAbx(): void {
    const run = this.abx;
    if (run === undefined) return;
    const score = abxScore(run.state);
    if (!score.done) {
      el("cs-abx-trial").textContent = `Trial ${score.trial} of ${score.trials}: A is ${run.a + 1}, B is ${run.b + 1}.`;
      return;
    }
    this.listening.stop();
    el("cs-abx-run").hidden = true;
    const chance = (score.p ?? 1) * 100;
    el("cs-abx-result").textContent =
      `${score.correct} of ${score.trials} right. The chance of doing at least this well by guessing is ` +
      `${chance < 0.1 ? "below 0.1" : chance.toFixed(1)} %.`;
    this.abx = undefined;
  }

  /** Stop everything and let go of every song. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.abort.abort();
    this.worker.terminate();
    this.listening.close();
    this.songs.length = 0;
    this.reference = undefined;
    this.difference = undefined;
    this.diffChart = undefined;
    el("cs-songs").replaceChildren();
    resetPanels();
    this.resume();
  }
}

/** Empty the shared panels: the average chart and legend, Difference, ABX and the pickers. */
function resetPanels(): void {
  const average = el<HTMLCanvasElement>("cs-average");
  average.getContext("2d")?.clearRect(0, 0, average.width, average.height);
  el("cs-legend").replaceChildren();
  el("cs-diff-result").textContent = "";
  el("cs-diff-view").hidden = true;
  // A fresh canvas lets go of the last difference (its zoom handlers hold its spectrogram).
  const diff = el<HTMLCanvasElement>("cs-diff-canvas");
  diff.replaceWith(diff.cloneNode());
  el("cs-abx-run").hidden = true;
  el("cs-abx-result").textContent = "";
  el("cs-abx-start").textContent = `Start ${ABX_TRIALS} trials`;
  for (const id of ["cs-diff-a", "cs-diff-b", "cs-abx-a", "cs-abx-b"]) {
    el<HTMLSelectElement>(id).replaceChildren();
    delete el(id).dataset["chosen"];
  }
  el<HTMLButtonElement>("cs-diff-run").disabled = true;
  el<HTMLButtonElement>("cs-abx-start").disabled = true;
}

/* ---- Wiring -------------------------------------------------------------- */

let session: Session | undefined;
let wired = false;

function inField(target: EventTarget | null): boolean {
  return target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type === "text");
}

function onControl(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest("button, a, summary, input") !== null;
}

function wire(dialog: HTMLDialogElement): void {
  if (wired) return;
  wired = true;
  dialog.addEventListener("close", () => {
    session?.close();
    session = undefined;
  });
  el("cs-close").addEventListener("click", () => dialog.close());
  // On the document, not the dialog: after a click on a canvas the focus is on the body, outside it.
  document.addEventListener("keydown", (event) => {
    if (!dialog.open) return;
    const action = compareKey({
      key: event.key,
      code: event.code,
      modifier: event.ctrlKey || event.metaKey || event.altKey,
      inField: inField(event.target),
      onButton: onControl(event.target),
    });
    if (action === undefined) return;
    // Compare's own: never the paused player's behind it.
    event.preventDefault();
    event.stopPropagation();
    if (action.kind === "switch") session?.key(action.index);
    else session?.toggle();
  });
  el("cs-stop").addEventListener("click", () => session?.listening.stop());
  el("cs-seek").addEventListener("input", () => session?.seekInput());
  el("cs-seek").addEventListener("change", () => session?.seekChange());
  el("cs-level").addEventListener("change", () => session?.listening.refreshGain());
  el("cs-log").addEventListener("change", () => session?.redraw());
  for (const id of ["cs-diff-a", "cs-diff-b", "cs-abx-a", "cs-abx-b"]) {
    el(id).addEventListener("change", () => (el(id).dataset["chosen"] = "true"));
  }
  el("cs-diff-run").addEventListener("click", () => void session?.subtract());
  el("cs-diff-play").addEventListener("click", () => session?.playDifference());
  el("cs-abx-start").addEventListener("click", () => session?.startAbx());
  el("cs-abx-play-a").addEventListener("click", () => session?.abxPlay("A"));
  el("cs-abx-play-b").addEventListener("click", () => session?.abxPlay("B"));
  el("cs-abx-play-x").addEventListener("click", () => session?.abxPlay("X"));
  el("cs-abx-is-a").addEventListener("click", () => session?.abxSay("A"));
  el("cs-abx-is-b").addEventListener("click", () => session?.abxSay("B"));
  let resizing: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener("resize", () => {
    clearTimeout(resizing);
    resizing = setTimeout(() => session?.redraw(), 150);
  });
}

/** Open the popup on up to 6 playable songs; the player pauses until it closes. */
export function openCompare(tracks: Track[]): void {
  const dialog = el<HTMLDialogElement>("compare-songs");
  wire(dialog);
  // Modal: nothing behind it can open another while it is open.
  if (dialog.open) return;
  const songs = tracks.filter(playable).slice(0, MAX_COMPARE);
  if (songs.length < 2) {
    void openDialog({
      title: "Compare songs",
      body: [
        `Compare needs at least 2 Qobuz songs that can play; ${songs.length === 0 ? "none" : "only 1"} of the ` +
          `${tracks.length === 1 ? "song" : `${tracks.length} songs`} chosen can.`,
      ],
      confirm: "Close",
      cancel: null,
    });
    return;
  }
  const left = tracks.length - songs.length;
  const note = left > 0 ? `${left} left out: only Qobuz songs that play, up to ${MAX_COMPARE}` : "";
  dialog.showModal();
  let created: Session;
  try {
    created = new Session(songs, note);
  } catch (error) {
    dialog.close();
    throw error;
  }
  // Paused only once the session can give it back. A preview still running stops, and its hold
  // gives way to Compare's: the player comes back once, when Compare closes, as it was before the preview.
  created.resume = pauseForInterruption();
  endPreview();
  session = created;
  void created.run();
}
