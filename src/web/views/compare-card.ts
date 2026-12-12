/** One song's card in Compare: what Qobuz says, progress, verdicts, charts and numbers. DOM glue. */

import type { PlayerTicket, Track } from "../api.js";
import { titleOf } from "../tracks.js";
import type { SongAnalysis } from "../../ui/audio-analysis/analyse.js";
import { figures } from "../../ui/audio-analysis/verdicts.js";
import { drawWaveform, spectrogramChart, type SpectrogramChart } from "./compare-charts.js";

export function make<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function hires(format: { bitDepth?: number; samplingRate?: number }): boolean {
  return (format.bitDepth ?? 0) > 16 || (format.samplingRate ?? 0) > 48;
}

export class SongCard {
  readonly root = make("article", "cs-song");
  readonly play = make("button", "secondary small", "Play");
  readonly preview = make("button", "secondary small", "Preview");
  private readonly delivered = make("span", "quality");
  private readonly identical = make("p", "cs-identical");
  private readonly progress = make("progress", "cs-progress");
  private readonly status = make("span", "hint cs-step");
  private readonly error = make("p", "error");
  private readonly verdictList = make("ul", "cs-verdicts");
  private readonly body = make("div", "cs-body");
  private readonly timing = make("p", "hint cs-timing");
  chart: SpectrogramChart | undefined;
  private waveform: (() => void) | undefined;

  constructor(track: Track, index: number, colour: string) {
    this.root.style.setProperty("--song", colour);
    const head = make("header", "cs-song-head");
    const key = make("span", "cs-key", String(index + 1));
    key.title = `Key ${index + 1} switches to this song`;
    const text = make("div", "cs-song-text");
    text.append(make("b", "cs-song-title", titleOf(track)), make("span", "hint", track.artist ?? ""));
    this.delivered.hidden = true;
    this.delivered.title = "The format Qobuz delivered";
    this.play.type = "button";
    this.preview.type = "button";
    this.play.disabled = true;
    this.preview.disabled = true;
    this.play.setAttribute("aria-pressed", "false");
    this.play.setAttribute("aria-label", `Play ${titleOf(track)}`);
    this.preview.setAttribute("aria-label", `Preview ${titleOf(track)}`);
    head.append(key, text, this.delivered, this.play, this.preview);

    const claims = [
      track.album,
      track.releaseDate,
      track.isrc !== undefined ? `ISRC ${track.isrc}` : undefined,
      track.bitDepth !== undefined && track.samplingRate !== undefined ? `Qobuz lists ${track.bitDepth}/${track.samplingRate}` : undefined,
    ].filter((c): c is string => c !== undefined && c !== "");
    const claim = make("p", "hint cs-claim", claims.join(" · "));
    this.identical.hidden = true;
    const progress = make("div", "cs-progress-row");
    this.progress.max = 1;
    this.progress.removeAttribute("value");
    progress.append(this.progress, this.status);
    this.error.hidden = true;
    this.error.setAttribute("role", "alert");
    this.verdictList.hidden = true;
    this.body.hidden = true;
    this.timing.hidden = true;
    this.root.append(head, claim, this.identical, progress, this.error, this.verdictList, this.body, this.timing);
    this.step("Waiting");
  }

  step(text: string, fraction?: number): void {
    this.status.textContent = text;
    if (fraction === undefined) this.progress.removeAttribute("value");
    else this.progress.value = fraction;
  }

  format(format: PlayerTicket["format"]): void {
    this.delivered.textContent = format.label;
    this.delivered.classList.toggle("hires", hires(format));
    this.delivered.hidden = false;
  }

  fail(message: string): void {
    this.progress.parentElement!.hidden = true;
    this.error.textContent = message;
    this.error.hidden = false;
  }

  sameAs(others: number[]): void {
    this.identical.hidden = others.length === 0;
    this.identical.textContent =
      others.length === 0 ? "" : `Bit-identical audio to ${others.map((i) => i + 1).join(", ")} (same MD5)`;
  }

  fill(analysis: SongAnalysis, said: string[], colour: string, log: () => boolean, timing: string): void {
    this.progress.parentElement!.hidden = true;
    this.verdictList.replaceChildren(...(said.length > 0 ? said : ["Nothing to flag"]).map((v) => make("li", undefined, v)));
    this.verdictList.classList.toggle("quiet", said.length === 0);
    this.verdictList.hidden = false;

    const visuals = make("div", "cs-visuals");
    const canvas = make("canvas", "cs-spectrogram");
    canvas.setAttribute("aria-label", "Spectrogram: drag to zoom, double-click to see it whole");
    const caption = make("span", "hint");
    const reset = make("button", "secondary small", "See it whole");
    reset.type = "button";
    const foot = make("div", "cs-chart-foot");
    foot.append(caption, reset);
    const wave = make("canvas", "cs-waveform");
    wave.setAttribute("aria-label", "Waveform");
    visuals.append(canvas, foot, wave);

    const list = make("dl", "cs-figures");
    for (const { label, value } of figures(analysis)) list.append(make("dt", undefined, label), make("dd", undefined, value));
    this.body.replaceChildren(visuals, list);
    this.body.hidden = false;
    this.chart = spectrogramChart(canvas, analysis.spectrogram, caption, log);
    reset.addEventListener("click", () => this.chart?.reset());
    this.waveform = () => drawWaveform(wave, analysis.waveform, colour);
    this.redraw();
    this.timing.textContent = timing;
    this.timing.hidden = false;
  }

  redraw(): void {
    this.chart?.draw();
    this.waveform?.();
  }

  listenable(): void {
    this.play.disabled = false;
    this.preview.disabled = false;
  }

  playing(on: boolean): void {
    this.play.setAttribute("aria-pressed", String(on));
    this.play.textContent = on ? "Stop" : "Play";
    this.root.classList.toggle("playing", on);
  }
}
