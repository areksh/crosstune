/**
 * Tickets for the page's <audio> element: an unguessable name for one song
 * opened as one file (its format, route and size), so the page never holds a
 * Qobuz address or token and every range request reads the same file. They
 * last 12 hours and at most 1000 are kept (the oldest is dropped).
 */

import { randomBytes } from "node:crypto";

import type { OpenedAudio } from "../services/qobuz/audio/qobuz-audio.js";

export interface TicketEntry {
  /** The file the ticket was issued for: `/audio` reopens it, never another format or route. */
  opened: OpenedAudio;
}

const LIFETIME_MS = 12 * 60 * 60 * 1000;
const MAX_TICKETS = 1000;

export class AudioTickets {
  private readonly entries = new Map<string, { entry: TicketEntry; expires: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(entry: TicketEntry): string {
    const ticket = randomBytes(32).toString("hex");
    this.entries.set(ticket, { entry: { opened: { ...entry.opened } }, expires: this.now() + LIFETIME_MS });
    while (this.entries.size > MAX_TICKETS) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return ticket;
  }

  redeem(ticket: string): TicketEntry | undefined {
    const held = this.entries.get(ticket);
    if (held === undefined) return undefined;
    if (this.now() >= held.expires) {
      this.entries.delete(ticket);
      return undefined;
    }
    return held.entry;
  }
}
