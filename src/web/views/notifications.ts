/**
 * Settings' notifications: where crosstune sends its message after a
 * scheduled pass, and which events it tells about.
 *
 * The server never sends an address, a token or a header value back, so none
 * is kept here: the fields are emptied once a channel is added.
 */

import { channelName, type PublicChannel, type PublicNotify, EVENT_NAMES, type EventName } from "../../notify/model.js";
import type { SendResult } from "../../notify/send.js";
import { channelDetail, eventLabel, fieldsFor, parseHeaders, resultLine, urlPlaceholder } from "../../ui/notify-view.js";
import { api } from "../api.js";
import { openDialog } from "../dialog.js";
import { el, showError } from "../dom.js";
import { VIEW_SHOWN } from "../route-state.js";

interface NotifyResponse {
  notify: PublicNotify;
  problems?: string[];
}

let current: PublicNotify | undefined;

function setLines(list: HTMLElement, lines: readonly string[], failed: (index: number) => boolean = () => false): void {
  list.replaceChildren();
  lines.forEach((text, index) => {
    const item = document.createElement("li");
    item.textContent = text;
    item.classList.toggle("is-failed", failed(index));
    list.appendChild(item);
  });
  list.hidden = lines.length === 0;
}

function showResults(lines: readonly string[], failed?: (index: number) => boolean): void {
  setLines(el("notify-result"), lines, failed);
}

function clearMessages(): void {
  showError(el("notify-error"), undefined);
  showResults([]);
}

function showEvents(events: PublicNotify["events"]): void {
  for (const name of EVENT_NAMES) {
    el<HTMLInputElement>(`notify-event-${name}`).checked = events[name];
  }
}

function render(notify: PublicNotify): void {
  current = notify;
  const list = el("notify-channels");
  list.replaceChildren();
  for (const channel of notify.channels) {
    list.appendChild(channelItem(channel));
  }
  showEvents(notify.events);
}

function channelItem(channel: PublicChannel): HTMLElement {
  const item = document.createElement("li");
  item.className = "notify-channel";
  const name = document.createElement("span");
  name.textContent = channelName(channel);
  item.appendChild(name);
  const detail = channelDetail(channel);
  if (detail !== "") {
    const note = document.createElement("span");
    note.className = "hint";
    note.textContent = detail;
    item.appendChild(note);
  }
  const actions = document.createElement("span");
  actions.className = "account-actions";
  const test = document.createElement("button");
  test.type = "button";
  test.className = "secondary";
  test.textContent = "Test";
  test.addEventListener("click", () => void onTest(channel.id, test));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "secondary danger-text";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => void onRemove(channel, remove));
  actions.append(test, remove);
  item.appendChild(actions);
  return item;
}

async function load(): Promise<void> {
  clearMessages();
  try {
    const read = await api<NotifyResponse>("GET", "/api/notify");
    setLines(el("notify-problems"), read.problems ?? []);
    render(read.notify);
  } catch (error) {
    // Show no channel that could not be confirmed.
    current = undefined;
    el("notify-channels").replaceChildren();
    setLines(el("notify-problems"), []);
    showError(el("notify-error"), (error as Error).message);
  }
}

function showFields(): void {
  const type = el<HTMLSelectElement>("notify-type").value as PublicChannel["type"];
  const fields = fieldsFor(type);
  el("notify-url-field").hidden = !fields.url;
  el<HTMLInputElement>("notify-url").placeholder = urlPlaceholder(type);
  el("notify-token-field").hidden = fields.token === false;
  el("notify-token-label").textContent = fields.token === "optional" ? "Token (optional)" : "Token";
  el("notify-headers-field").hidden = !fields.headers;
}

async function onAdd(): Promise<void> {
  const button = el<HTMLButtonElement>("notify-add");
  const type = el<HTMLSelectElement>("notify-type").value;
  const fields = fieldsFor(type as PublicChannel["type"]);
  clearMessages();
  button.disabled = true;
  try {
    const url = el<HTMLInputElement>("notify-url").value.trim();
    const token = el<HTMLInputElement>("notify-token").value;
    const headers = fields.headers ? parseHeaders(el<HTMLTextAreaElement>("notify-headers").value) : {};
    const body = {
      type,
      ...(fields.url && { url }),
      ...(fields.token !== false && token !== "" && { token }),
      ...(Object.keys(headers).length > 0 && { headers }),
    };
    const saved = await api<NotifyResponse>("POST", "/api/notify/channels", body);
    el<HTMLInputElement>("notify-url").value = "";
    el<HTMLInputElement>("notify-token").value = "";
    el<HTMLTextAreaElement>("notify-headers").value = "";
    render(saved.notify);
  } catch (error) {
    showError(el("notify-error"), (error as Error).message);
  } finally {
    button.disabled = false;
  }
}

async function onTest(id: string | undefined, button: HTMLButtonElement): Promise<void> {
  clearMessages();
  button.disabled = true;
  try {
    const { results } = await api<{ results: SendResult[] }>("POST", "/api/notify/test", id === undefined ? {} : { id });
    showResults(
      results.length === 0 ? ["There is no channel to send to."] : results.map(resultLine),
      (index) => results[index]?.ok === false,
    );
  } catch (error) {
    showError(el("notify-error"), (error as Error).message);
  } finally {
    button.disabled = false;
  }
}

async function onRemove(channel: PublicChannel, button: HTMLButtonElement): Promise<void> {
  const confirmed = await openDialog({
    title: "Remove this channel?",
    body: [channelName(channel), "crosstune will stop sending it messages. To use it again you add it again."],
    confirm: "Remove",
    danger: true,
  });
  if (!confirmed) {
    return;
  }
  clearMessages();
  button.disabled = true;
  try {
    const saved = await api<NotifyResponse>("POST", "/api/notify/channels/remove", { id: channel.id });
    render(saved.notify);
  } catch (error) {
    showError(el("notify-error"), (error as Error).message);
    button.disabled = false;
  }
}

async function onEvent(name: EventName, box: HTMLInputElement): Promise<void> {
  const was = current?.events[name] ?? !box.checked;
  clearMessages();
  try {
    const saved = await api<NotifyResponse>("PUT", "/api/notify/events", { [name]: box.checked });
    render(saved.notify);
  } catch (error) {
    box.checked = was;
    showError(el("notify-error"), (error as Error).message);
  }
}

/** Wire up the notifications section. Call once on load. */
export function initNotificationsView(): void {
  const events = el("notify-events");
  for (const name of EVENT_NAMES) {
    const label = document.createElement("label");
    label.className = "checkbox";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.id = `notify-event-${name}`;
    box.addEventListener("change", () => void onEvent(name, box));
    label.append(box, ` ${eventLabel(name)}`);
    events.appendChild(label);
  }
  el("notify-type").addEventListener("change", showFields);
  el("notify-add").addEventListener("click", () => void onAdd());
  el<HTMLButtonElement>("notify-test-all").addEventListener("click", (event) => void onTest(undefined, event.currentTarget as HTMLButtonElement));
  showFields();
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "accounts") {
      void load();
    }
  });
}
