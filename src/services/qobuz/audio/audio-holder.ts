/**
 * The Qobuz audio of the current sign-in. Each sign-in gets its own
 * {@link QobuzAudio} over a cache of its own (held to the same live cap); a
 * sign-out or a new sign-in closes the old one, so its remembered addresses,
 * keys and cached audio are let go.
 */

import type { AudioClient } from "./qobuz-audio.js";
import { QobuzAudio } from "./qobuz-audio.js";
import { ByteCache } from "./byte-cache.js";

export class QobuzAudioHolder {
  #audio: QobuzAudio | undefined;
  readonly #capBytes: () => number;

  constructor(capBytes: () => number) {
    this.#capBytes = capBytes;
  }

  /** The audio of the latest sign-in, if any is held. */
  get current(): QobuzAudio | undefined {
    return this.#audio;
  }

  /** A new sign-in: the audio over its client; the previous one is closed. */
  replace(client: AudioClient): QobuzAudio {
    this.#audio?.close();
    this.#audio = new QobuzAudio({ client, cache: new ByteCache(this.#capBytes) });
    return this.#audio;
  }

  /** Signed out: close the audio and hold none. */
  drop(): void {
    this.#audio?.close();
    this.#audio = undefined;
  }
}
