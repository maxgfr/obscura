import { expect, test } from "bun:test";
import {
  createHostIdentity,
  createJoinKey,
  createMediaBox,
  openAnswer,
  signAnswer,
} from "./pairing";
import type { Message } from "./signal";

function fixture() {
  const host = createHostIdentity();
  const join = createJoinKey();
  const topic = "ab".repeat(32);
  const offer: Message = {
    t: "offer",
    from: "a".repeat(32),
    sdp: "offer",
    kemPublic: join.publicText,
    ts: 1,
  };
  const media = createMediaBox(join.publicText);
  const answer = signAnswer(host, topic, offer, {
    t: "answer",
    from: "b".repeat(32),
    to: offer.from,
    sdp: "answer",
    mediaSession: "12".repeat(16),
    mediaBox: media.box,
    ts: 2,
  });
  return { host, join, topic, offer, media, answer };
}

test("only the intended joiner's PQ KEM key opens the authenticated answer", () => {
  const { host, join, topic, offer, media, answer } = fixture();
  expect(openAnswer(join.secret, host.fingerprint, topic, offer, answer)).toEqual(media.key);
  const other = createJoinKey();
  expect(() => openAnswer(other.secret, host.fingerprint, topic, offer, answer)).toThrow();
  expect(() =>
    openAnswer(join.secret, createHostIdentity().fingerprint, topic, offer, answer),
  ).toThrow();
  expect(() => openAnswer(join.secret, host.fingerprint, "00".repeat(32), offer, answer)).toThrow();
});

test("the host signature binds the immutable offer and the complete answer", () => {
  const { host, join, topic, offer, answer } = fixture();
  expect(() =>
    openAnswer(join.secret, host.fingerprint, topic, { ...offer, sdp: "different" }, answer),
  ).toThrow();
  for (const changed of [
    { ...answer, sdp: "other" },
    { ...answer, to: "c".repeat(32) },
    { ...answer, mediaSession: "34".repeat(16) },
    { ...answer, mediaBox: createMediaBox(join.publicText).box },
    { ...answer, ts: 3 },
  ])
    expect(() => openAnswer(join.secret, host.fingerprint, topic, offer, changed)).toThrow();
});
