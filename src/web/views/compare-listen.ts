/**
 * Listening in Compare, through Web Audio: one song (or the difference) at a
 * time, switched at the same point in the music, level-matched when asked.
 * Positions are kept on the reference song's clock (the first analysed song);
 * each song's offset to it comes from the alignment. DOM glue over
 * src/ui/audio-analysis/listening.ts.
 */

import { alignedPosition } from "../../ui/audio-analysis/listening.js";
import { PREVIEW_FADE_SECONDS, previewWindow } from "../../ui/player/preview.js";

/** A short ramp on every start and stop, so a switch does not click. */
const RAMP_SECONDS = 0.015;

export interface Playable {
  buffer: AudioBuffer;
  /** Seconds by which this song lags the reference. */
  offset: number;
}

interface Running {
  source: AudioBufferSourceNode;
  gain: GainNode;
  /** The song's index, or -1 for something else (the difference). */
  index: number;
  /** Context time at which the song was at `from`. */
  startedAt: number;
  from: number;
  offset: number;
  /** Not shown on the songs' cards (an ABX X). */
  hidden: boolean;
  /** Level-matched whatever the switch says (ABX). */
  matched: boolean;
}

let shared: AudioContext | undefined;

/** One context for the page: its rate is the rate Compare plays (and subtracts) at. */
export function audioContext(): AudioContext {
  shared ??= new AudioContext();
  return shared;
}

export class Listening {
  readonly context = audioContext();
  private running: Running | undefined;
  /** Where playing stopped, on the reference clock. */
  private stoppedAt = 0;
  /** The song last played (not an ABX X): what Space starts again. */
  private last: { index: number; matched: boolean } | undefined;
  private readonly listeners: Array<() => void> = [];

  constructor(
    private readonly songs: () => Array<Playable | undefined>,
    /** The song's gain: level-matched when `matched`, else as the switch says. */
    private readonly gainOf: (index: number, matched: boolean) => number,
  ) {}

  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** The song playing as shown on the cards (not an ABX X), or undefined. */
  playingIndex(): number | undefined {
    const r = this.running;
    return r !== undefined && !r.hidden && r.index >= 0 ? r.index : undefined;
  }

  isPlaying(): boolean {
    return this.running !== undefined;
  }

  /** The position on the reference clock. */
  position(): number {
    const r = this.running;
    if (r === undefined) return this.stoppedAt;
    return r.from + (this.context.currentTime - r.startedAt) - r.offset;
  }

  /** The longest song, on the reference clock. */
  length(): number {
    return this.songs().reduce((m, s) => (s === undefined ? m : Math.max(m, s.buffer.duration - s.offset)), 0);
  }

  /** Play song `index` from the reference clock's `at` (default: where things are now). */
  play(index: number, options: { at?: number; hidden?: boolean; matched?: boolean } = {}): void {
    const song = this.songs()[index];
    if (song === undefined) return;
    const at = options.at ?? this.position();
    const from = alignedPosition(at, 0, song.offset, song.buffer.duration);
    const matched = options.matched === true;
    if (options.hidden !== true) this.last = { index, matched };
    this.start(song.buffer, from, this.gainOf(index, matched), { index, offset: song.offset, hidden: options.hidden === true, matched });
  }

  /** The preview window of song `index`, faded in and out. */
  preview(index: number, startSeconds: number, lengthSeconds: number): void {
    const song = this.songs()[index];
    if (song === undefined) return;
    const w = previewWindow(song.buffer.duration, startSeconds, lengthSeconds);
    this.start(song.buffer, w.from, this.gainOf(index, false), {
      index,
      offset: song.offset,
      hidden: false,
      matched: false,
      length: Math.min(w.to, song.buffer.duration) - w.from,
      fade: PREVIEW_FADE_SECONDS,
    });
  }

  /** Space: stop what plays, or play the last song played (else the first) from where things are. */
  toggle(fallback: number): void {
    if (this.running !== undefined) {
      this.stop();
      return;
    }
    this.play(this.last?.index ?? fallback, { matched: this.last?.matched ?? false });
  }

  /** Play any buffer at the context's rate (the difference) from its start. */
  playBuffer(buffer: AudioBuffer): void {
    this.start(buffer, 0, 1, { index: -1, offset: 0, hidden: false, matched: false });
  }

  /** Move to `at` on the reference clock, carrying on with what plays. */
  seek(at: number): void {
    const r = this.running;
    if (r === undefined || r.index < 0) {
      this.stoppedAt = Math.max(0, at);
      this.changed();
      return;
    }
    this.play(r.index, { at, hidden: r.hidden, matched: r.matched });
  }

  /** Apply a changed gain to what plays. */
  refreshGain(): void {
    const r = this.running;
    if (r === undefined || r.index < 0) return;
    r.gain.gain.setTargetAtTime(this.gainOf(r.index, r.matched), this.context.currentTime, RAMP_SECONDS);
  }

  stop(): void {
    const r = this.running;
    if (r === undefined) return;
    this.stoppedAt = r.index >= 0 ? Math.max(0, this.position()) : this.stoppedAt;
    this.release(r);
    this.running = undefined;
    this.changed();
  }

  private release(r: Running): void {
    const now = this.context.currentTime;
    r.source.onended = null;
    r.gain.gain.cancelScheduledValues(now);
    r.gain.gain.setValueAtTime(r.gain.gain.value, now);
    r.gain.gain.linearRampToValueAtTime(0, now + RAMP_SECONDS);
    r.source.stop(now + RAMP_SECONDS + 0.005);
  }

  private start(
    buffer: AudioBuffer,
    from: number,
    level: number,
    options: { index: number; offset: number; hidden: boolean; matched: boolean; length?: number; fade?: number },
  ): void {
    void this.context.resume();
    if (this.running !== undefined) this.release(this.running);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    const gain = this.context.createGain();
    source.connect(gain).connect(this.context.destination);
    const now = this.context.currentTime;
    const fade = options.fade ?? RAMP_SECONDS;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + fade);
    if (options.length !== undefined) {
      const end = now + Math.max(fade * 2, options.length);
      gain.gain.setValueAtTime(level, end - fade);
      gain.gain.linearRampToValueAtTime(0, end);
      source.start(now, from, end - now);
    } else {
      source.start(now, Math.min(from, buffer.duration));
    }
    const running: Running = { source, gain, index: options.index, startedAt: now, from, offset: options.offset, hidden: options.hidden, matched: options.matched };
    source.onended = () => {
      if (this.running !== running) return;
      this.stoppedAt = running.index >= 0 ? Math.max(0, this.position()) : this.stoppedAt;
      this.running = undefined;
      this.changed();
    };
    this.running = running;
    this.changed();
  }

  /** Stop and let go of the audio. */
  close(): void {
    this.stop();
    void this.context.suspend().catch(() => undefined);
  }
}
