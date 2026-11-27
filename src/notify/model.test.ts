import { describe, expect, it } from "vitest";

import {
  addChannel,
  channelName,
  DEFAULT_NOTIFY,
  NotifyError,
  publicNotify,
  readNotify,
  removeChannel,
  setEvents,
  type NotifyConfig,
} from "./model.js";

const id = () => "a1b2c3d4";

/** The five channels of the first test, with ids 00000001 to 00000005. */
function fiveChannels(): NotifyConfig {
  let config = DEFAULT_NOTIFY;
  config = addChannel(config, { type: "ntfy", url: "https://ntfy.sh/my-topic", token: "tk_1" }, () => "00000001");
  config = addChannel(config, { type: "gotify", url: "http://nas.local:8080", token: "AbC" }, () => "00000002");
  config = addChannel(config, { type: "discord", url: "https://discord.com/api/webhooks/1/xyz" }, () => "00000003");
  config = addChannel(config, { type: "webhook", url: "https://example.org/hook", headers: { "X-Key": "s3cret" } }, () => "00000004");
  config = addChannel(config, { type: "desktop" }, () => "00000005");
  return config;
}

describe("addChannel", () => {
  it("adds each kind", () => {
    const config = fiveChannels();
    expect(config.channels.map((channel) => channel.id)).toEqual(["00000001", "00000002", "00000003", "00000004", "00000005"]);
    expect(DEFAULT_NOTIFY.channels).toEqual([]);
  });
  it.each([
    [{ type: "smoke" }, /type must be one of: ntfy, gotify, discord, webhook, desktop/],
    [{ type: "ntfy", url: "ftp://ntfy.sh/t" }, /address must start with http:\/\/ or https:\/\//],
    [{ type: "ntfy", url: "https://ntfy.sh" }, /an ntfy address ends with its topic/],
    [{ type: "ntfy", url: "https://ntfy.sh/a/b" }, /an ntfy address ends with its topic/],
    [{ type: "gotify", url: "https://g.example" }, /a Gotify channel needs a token/],
    [{ type: "discord", url: "http://discord.com/api/webhooks/1/x" }, /a Discord address must start with https:\/\//],
    [{ type: "discord", url: "https://discord.com/api/webhooks/1/x", token: "t" }, /unknown setting: token/],
    [{ type: "webhook", url: "https://e.org", headers: { "Bad Name": "v" } }, /header names/],
    [{ type: "webhook", url: "https://e.org", headers: { A: "line\nbreak" } }, /header values/],
    [{ type: "desktop", url: "https://e.org" }, /unknown setting: url/],
    ["text", /a channel must be an object/],
  ])("refuses %j", (input, message) => {
    expect(() => addChannel(DEFAULT_NOTIFY, input, id)).toThrow(NotifyError);
    expect(() => addChannel(DEFAULT_NOTIFY, input, id)).toThrow(message);
  });
  it("never repeats an address or a token in an error", () => {
    let refused = 0;
    for (const input of [
      { type: "ntfy", url: "ftp://ntfy.sh/secret-topic" },
      { type: "ntfy", url: "https://ntfy.sh/secret-topic/more" },
      { type: "webhook", url: "https://e.org/secret-path", headers: { A: "tok\nen" } },
      { type: "gotify", url: "https://g.example/secret-path", token: "" },
    ]) {
      try {
        addChannel(DEFAULT_NOTIFY, input, id);
      } catch (error) {
        refused += 1;
        expect((error as Error).message).not.toMatch(/secret|tok\\?n/);
      }
    }
    expect(refused).toBe(4);
  });
  it.each([
    [{ type: "webhook", url: "https://user:pass@example.org/x" }],
    [{ type: "ntfy", url: "https://user@ntfy.sh/topic" }],
  ])("refuses an address with a user name or password: %j", (input) => {
    const message = "an address must not contain a user name or password; use a token or a header instead";
    expect(() => addChannel(DEFAULT_NOTIFY, input, id)).toThrow(NotifyError);
    expect(() => addChannel(DEFAULT_NOTIFY, input, id)).toThrow(message);
    try {
      addChannel(DEFAULT_NOTIFY, input, id);
    } catch (error) {
      expect((error as Error).message).not.toMatch(/pass@|user:|example\.org/);
    }
  });
  it("allows one desktop channel and ten channels in all", () => {
    const withDesktop = addChannel(DEFAULT_NOTIFY, { type: "desktop" }, () => "00000001");
    expect(() => addChannel(withDesktop, { type: "desktop" }, id)).toThrow(/already have desktop notifications/);
    let config = DEFAULT_NOTIFY;
    for (let n = 0; n < 10; n++) {
      config = addChannel(config, { type: "discord", url: "https://discord.com/api/webhooks/1/x" }, () => `0000000${n}`);
    }
    expect(config.channels).toHaveLength(10);
    expect(() => addChannel(config, { type: "desktop" }, id)).toThrow(/at most 10 channels/);
  });
});

it("removeChannel removes by id, and says when there is none", () => {
  const config = removeChannel(fiveChannels(), "00000002");
  expect(config.channels.map((channel) => channel.id)).toEqual(["00000001", "00000003", "00000004", "00000005"]);
  expect(() => removeChannel(config, "00000002")).toThrow(NotifyError);
  expect(() => removeChannel(config, "00000002")).toThrow("no channel 00000002");
});

it("the weekly summary is off by default and can be switched on; an old config reads it as off", () => {
  expect(DEFAULT_NOTIFY.events.digest).toBe(false);
  expect(setEvents(DEFAULT_NOTIFY, { digest: true }).events.digest).toBe(true);
  const read = readNotify({ channels: [], events: { changes: false, failures: true, signIn: true, conflicts: true } });
  expect(read.problems).toEqual([]);
  expect(read.config.events).toEqual({ changes: false, failures: true, signIn: true, conflicts: true, digest: false, outside: false });
});

it("setEvents changes only the events named, and refuses others", () => {
  expect(setEvents(DEFAULT_NOTIFY, { changes: false }).events).toEqual({ changes: false, failures: true, signIn: true, conflicts: true, digest: false, outside: false });
  expect(() => setEvents(DEFAULT_NOTIFY, { foo: true })).toThrow(/unknown event: foo/);
  expect(() => setEvents(DEFAULT_NOTIFY, { changes: "no" })).toThrow(/changes must be true or false/);
  expect(() => setEvents(DEFAULT_NOTIFY, [])).toThrow(NotifyError);
});

describe("readNotify", () => {
  it("is the default when there is nothing", () => expect(readNotify(undefined)).toEqual({ config: DEFAULT_NOTIFY, problems: [] }));
  it("keeps the good channels and reports the bad one without its address", () => {
    const { config, problems } = readNotify({
      channels: [
        { id: "00000001", type: "ntfy", url: "https://ntfy.sh/good" },
        { id: "00000002", type: "ntfy", url: "ftp://ntfy.sh/secret-topic" },
        { id: "nope", type: "desktop" },
      ],
      events: { changes: false, conflicts: "yes" },
    });
    expect(config.channels).toEqual([{ id: "00000001", type: "ntfy", url: "https://ntfy.sh/good" }]);
    expect(config.events).toEqual({ changes: false, failures: true, signIn: true, conflicts: true, digest: false, outside: false });
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).not.toMatch(/secret-topic/);
    expect(problems[0]).toBe("notify.channels[1] (ntfy): the address must start with http:// or https://");
  });
  it("drops a repeated id and a second desktop channel", () => {
    const { config, problems } = readNotify({
      channels: [
        { id: "00000001", type: "desktop" },
        { id: "00000001", type: "discord", url: "https://discord.com/api/webhooks/1/x" },
        { id: "00000002", type: "desktop" },
      ],
    });
    expect(config.channels).toEqual([{ id: "00000001", type: "desktop" }]);
    expect(problems).toHaveLength(2);
  });
  it("drops a stored channel whose address has a user name or password, without the address", () => {
    const { config, problems } = readNotify({ channels: [{ id: "00000001", type: "webhook", url: "https://user:pass@example.org/x" }] });
    expect(config.channels).toEqual([]);
    expect(problems).toEqual(["notify.channels[0] (webhook): an address must not contain a user name or password; use a token or a header instead"]);
    expect(problems.join()).not.toMatch(/pass@|user:|example\.org/);
  });
  it("reads a notify that is not an object as the default, with a problem", () => {
    expect(readNotify("text")).toEqual({ config: DEFAULT_NOTIFY, problems: ["notify must be an object"] });
  });
});

describe("publicNotify", () => {
  it("shows the host, whether there is a token, and header names only", () => {
    const config = fiveChannels();
    expect(publicNotify(config).channels).toEqual([
      { id: "00000001", type: "ntfy", host: "ntfy.sh", hasToken: true },
      { id: "00000002", type: "gotify", host: "nas.local:8080", hasToken: true },
      { id: "00000003", type: "discord", host: "discord.com" },
      { id: "00000004", type: "webhook", host: "example.org", headerNames: ["X-Key"] },
      { id: "00000005", type: "desktop" },
    ]);
    expect(JSON.stringify(publicNotify(config))).not.toMatch(/tk_1|AbC|xyz|s3cret|my-topic|\/hook/);
  });
  it("says an ntfy channel has no token when it has none", () => {
    const config = addChannel(DEFAULT_NOTIFY, { type: "ntfy", url: "https://ntfy.sh/t" }, id);
    expect(publicNotify(config).channels).toEqual([{ id: "a1b2c3d4", type: "ntfy", host: "ntfy.sh", hasToken: false }]);
  });
  it("names a channel for people", () => {
    expect(channelName({ id: "00000001", type: "ntfy", host: "ntfy.sh" })).toBe("ntfy at ntfy.sh (00000001)");
    expect(channelName({ id: "00000002", type: "gotify", host: "g.example" })).toBe("Gotify at g.example (00000002)");
    expect(channelName({ id: "00000003", type: "discord", host: "discord.com" })).toBe("Discord at discord.com (00000003)");
    expect(channelName({ id: "00000004", type: "webhook", host: "e.org" })).toBe("webhook at e.org (00000004)");
    expect(channelName({ id: "00000005", type: "desktop" })).toBe("Desktop notifications (00000005)");
  });
});

it("a change made outside crosstune is off by default, can be switched on, and an old config reads it as off", () => {
  expect(DEFAULT_NOTIFY.events.outside).toBe(false);
  expect(setEvents(DEFAULT_NOTIFY, { outside: true }).events.outside).toBe(true);
  const read = readNotify({ channels: [], events: { changes: true, failures: true, signIn: true, conflicts: true, digest: true } });
  expect(read.problems).toEqual([]);
  expect(read.config.events.outside).toBe(false);
  expect(read.config.events.digest).toBe(true);
});
