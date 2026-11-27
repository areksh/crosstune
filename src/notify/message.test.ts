import { describe, expect, it } from "vitest";
import { desktopCommand, messageOf, requestFor, TEST_MESSAGE, type Message } from "./message.js";
import type { Notice, NoticeKind } from "./notices.js";

function notice(kind: NoticeKind, text: string, urgent: boolean): Notice {
  return { key: `${kind}:${text}`, kind, event: "changes", text, urgent, standing: false };
}
const urgent = (text: string) => notice("failing", text, true);
const change = (text: string) => notice("changes", text, false);
const recovered = (text: string) => notice("recovered", text, false);
const waiting = (text: string) => ({ ...notice("suggestions", text, false), standing: true });

describe("messageOf", () => {
  it("is nothing for no notices", () => expect(messageOf([])).toBeUndefined());
  it.each([
    [[urgent("a")], "crosstune: 1 thing needs you"],
    [[urgent("a"), urgent("b"), change("c")], "crosstune: 2 things need you"],
    [[change("a")], "crosstune: 1 playlist updated"],
    [[change("a"), change("b")], "crosstune: 2 playlists updated"],
    [[recovered("a")], "crosstune"],
    [[waiting("a"), waiting("b")], "crosstune"],
    [[waiting("a"), change("b")], "crosstune: 1 playlist updated"],
  ])("titles %#", (notices, title) => expect(messageOf(notices)!.title).toBe(title));
  it("is urgent when any notice is", () => {
    expect(messageOf([change("a"), urgent("b")])!.urgent).toBe(true);
    expect(messageOf([change("a")])!.urgent).toBe(false);
  });
  it("lists one line each, and cuts a long list", () => {
    const message = messageOf(Array.from({ length: 200 }, (_, i) => change(`p${i}`)))!;
    const lines = message.body.split("\n");
    expect(lines).toHaveLength(31);
    expect(lines[0]).toBe("p0");
    expect(lines.at(-1)).toBe("and 170 more");
  });
  it("does not add a line when the list fits", () => {
    expect(messageOf([change("a"), recovered("b")])!.body).toBe("a\nb");
  });
});

describe("TEST_MESSAGE", () => {
  it("is the fixed test message", () =>
    expect(TEST_MESSAGE).toEqual({ title: "crosstune", body: "This is a test message from crosstune. Notifications are working.", urgent: false }));
});

const message: Message = { title: "crosstune: 1 playlist updated", body: "Björk 🎧: +2 tracks", urgent: false };

describe("requestFor", () => {
  it("posts to ntfy as JSON at the server's root, with the topic", () => {
    const request = requestFor({ id: "1", type: "ntfy", url: "https://ntfy.example:8443/my-topic", token: "tk" }, message);
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://ntfy.example:8443/");
    expect(request.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer tk" });
    expect(JSON.parse(request.body)).toEqual({ topic: "my-topic", title: message.title, message: message.body, priority: 3 });
  });
  it("posts to ntfy without a token, urgently, with a decoded topic", () => {
    const request = requestFor({ id: "1", type: "ntfy", url: "https://ntfy.sh/my%20topic" }, { ...message, urgent: true });
    expect(request.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(request.body)).toMatchObject({ topic: "my topic", priority: 4 });
  });
  it("cuts an ntfy message to 4000 bytes without splitting a character", () => {
    const channel = { id: "1", type: "ntfy", url: "https://ntfy.sh/t" } as const;
    for (const body of ["é".repeat(5000), "🎧".repeat(2000), `a${"🎧".repeat(2000)}`]) {
      const sent = JSON.parse(requestFor(channel, { ...message, body }).body).message as string;
      const bytes = new TextEncoder().encode(sent).length;
      expect(bytes).toBeLessThanOrEqual(4000);
      expect(bytes).toBeGreaterThan(3990);
      expect(sent.endsWith("…")).toBe(true);
      expect(sent.includes("\uFFFD")).toBe(false);
      expect(body.startsWith(sent.slice(0, -1))).toBe(true);
    }
  });
  it("leaves an ntfy message of 4000 bytes whole", () => {
    const body = "é".repeat(2000);
    const sent = JSON.parse(requestFor({ id: "1", type: "ntfy", url: "https://ntfy.sh/t" }, { ...message, body }).body).message;
    expect(sent).toBe(body);
  });
  it("posts to Gotify with its key", () => {
    const channel = { id: "1", type: "gotify", url: "http://nas.local:8080/", token: "gk" } as const;
    const request = requestFor(channel, message);
    expect(request.url).toBe("http://nas.local:8080/message");
    expect(request.headers).toEqual({ "Content-Type": "application/json", "X-Gotify-Key": "gk" });
    expect(JSON.parse(request.body)).toEqual({ title: message.title, message: message.body, priority: 4 });
    expect(JSON.parse(requestFor(channel, { ...message, urgent: true }).body).priority).toBe(8);
  });
  it("keeps the path a Gotify address has", () => {
    expect(requestFor({ id: "1", type: "gotify", url: "https://example.org/gotify//", token: "k" }, message).url).toBe(
      "https://example.org/gotify/message",
    );
  });
  it("posts to Discord within its limit", () => {
    const long = { ...message, body: "é".repeat(5000) };
    const content = JSON.parse(requestFor({ id: "1", type: "discord", url: "https://discord.com/api/webhooks/1/x" }, long).body).content as string;
    expect([...content]).toHaveLength(2000);
    expect(content.startsWith("**crosstune: 1 playlist updated**\n")).toBe(true);
    expect(content.endsWith("…")).toBe(true);
  });
  it("leaves a short Discord message whole", () => {
    const request = requestFor({ id: "1", type: "discord", url: "https://discord.com/api/webhooks/1/x" }, message);
    expect(JSON.parse(request.body)).toEqual({ content: `**${message.title}**\n${message.body}` });
    expect(request.url).toBe("https://discord.com/api/webhooks/1/x");
  });
  it("posts to a webhook with its headers, which cannot replace the content type", () => {
    const request = requestFor(
      { id: "1", type: "webhook", url: "https://example.org/hook", headers: { "X-Key": "v", "content-type": "text/plain" } },
      { ...message, urgent: true },
    );
    expect(request.headers).toEqual({ "Content-Type": "application/json", "X-Key": "v" });
    expect(JSON.parse(request.body)).toEqual({ title: message.title, body: message.body, urgent: true });
  });
});

describe("desktopCommand", () => {
  it("builds the command without a shell", () => {
    expect(desktopCommand("linux", { title: "t", body: "b", urgent: true })).toEqual({
      command: "notify-send",
      args: ["--app-name=crosstune", "--urgency=critical", "--", "t", "b"],
    });
    expect(desktopCommand("linux", { title: "t", body: "a\nb", urgent: false })!.args).toEqual([
      "--app-name=crosstune",
      "--urgency=normal",
      "--",
      "t",
      "a\nb",
    ]);
    expect(desktopCommand("darwin", { title: 'say "hi"', body: "a\\b\nc", urgent: false })).toEqual({
      command: "osascript",
      args: ["-e", 'display notification "a\\\\b; c" with title "say \\"hi\\""'],
    });
    expect(desktopCommand("win32", message)).toBeUndefined();
  });
  it("puts text that looks like an option after --", () => {
    expect(desktopCommand("linux", { title: "--urgency=low", body: "-h x", urgent: false })!.args).toEqual([
      "--app-name=crosstune",
      "--urgency=normal",
      "--",
      "--urgency=low",
      "-h x",
    ]);
  });
  it("turns every line terminator into a separator on macOS", () => {
    const args = desktopCommand("darwin", { title: "a\nb\r\nc\u2028d", body: "1\r2\u20283\u20294\r\n\n5", urgent: false })!.args;
    expect(args).toEqual(["-e", 'display notification "1; 2; 3; 4; 5" with title "a b c d"']);
  });
  it("keeps a script payload inside the quoted strings on macOS", () => {
    const payload = '" & (do shell script "id") & "';
    const args = desktopCommand("darwin", { title: payload, body: payload, urgent: false })!.args;
    const escaped = '\\" & (do shell script \\"id\\") & \\"';
    expect(args).toEqual(["-e", `display notification "${escaped}" with title "${escaped}"`]);
  });
});
