#!/usr/bin/env tsx
/**
 * The listener shoutbox: its rules, its moderation and its wiring.
 *
 *   npx tsx scripts/verify-shoutbox.ts
 *
 * A public text box on someone's station is a trust boundary, so the checks
 * split the same way the code does: the pure rules (what a shout is, what a name
 * is, where a new shout lands) are run directly, and the wiring is read to prove
 * the awkward parts are actually connected — that the public read only ever sees
 * `visible` rows, that the queue is the only place unfiltered rows escape, and
 * that the box is opt-in rather than on for everyone who upgrades.
 */
import fs from "node:fs";
import path from "node:path";
import {
  CHAT_ACTIONS,
  CHAT_BODY_MAX,
  CHAT_NAME_MAX,
  CHAT_SLOW_MAX,
  chatActionAllowed,
  chatActionOf,
  chatModerationOf,
  chatNameOf,
  chatSlowModeOf,
  chatStatusFor,
  cleanChatBody,
} from "../src/lib/chat-rules";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const read = (file: string): string => fs.readFileSync(path.join(process.cwd(), file), "utf8");

section("What a shout is");

check("a plain shout is kept as written", cleanChatBody("Hello from Leeds") === "Hello from Leeds");
check("edges are trimmed", cleanChatBody("   hi   ") === "hi");
check("newlines collapse into one line", cleanChatBody("first\nsecond\r\nthird") === "first second third");
check("runs of spaces collapse", cleanChatBody("a    b\t\tc") === "a b c");
check(
  "control characters do not reach the page",
  cleanChatBody("hi\u0000there\u0007") === "hi there",
  cleanChatBody("hi\u0000there\u0007")
);
check(
  "the right-to-left override is removed, so a shout cannot pretend to be another",
  !cleanChatBody("abc\u202edef").includes("\u202e")
);
check("zero-width characters are removed too", cleanChatBody("a\u200bb") === "ab");
check("a non-string is nothing", cleanChatBody(42) === "" && cleanChatBody(null) === "");
check("whitespace only is nothing", cleanChatBody(" \n\t ") === "");
check(
  `a long shout is cut to ${CHAT_BODY_MAX}`,
  [...cleanChatBody("x".repeat(400))].length === CHAT_BODY_MAX
);
check(
  "the cut counts code points, so an emoji is never split in half",
  (() => {
    const body = cleanChatBody("😀".repeat(300));
    return [...body].length === CHAT_BODY_MAX && !body.includes("\ufffd");
  })()
);
check("a shout of punctuation is still a shout", cleanChatBody("!!!") === "!!!");

section("What a name is");

check("a name is kept", chatNameOf("Sam", "Listener") === "Sam");
check("no name means the fallback", chatNameOf("", "Listener") === "Listener");
check("a non-string means the fallback", chatNameOf({}, "Listener") === "Listener");
check("a name is capped", [...chatNameOf("n".repeat(80), "Listener")].length === CHAT_NAME_MAX);
check("control characters are stripped from names", chatNameOf("a\u0000b", "Listener") === "a b");

section("Where a new shout lands");

check("pre-moderated stations hold every shout", chatStatusFor("all") === "pending");
check("unmoderated stations publish immediately", chatStatusFor("off") === "visible");
check("an unknown setting is the safe one", chatModerationOf("whatever") === "all");
check("only 'off' opens the box", chatModerationOf("off") === "off");

section("Slow mode");

check(`${CHAT_SLOW_MAX} seconds is the ceiling`, chatSlowModeOf(9999) === CHAT_SLOW_MAX);
check("zero is off", chatSlowModeOf(0) === 0);
check("a negative or junk value is off", chatSlowModeOf(-5) === 0 && chatSlowModeOf("abc") === 0);
check("a normal value is itself", chatSlowModeOf("10") === 10);

section("Moderator actions");

check("every action is known", CHAT_ACTIONS.length === 5 && CHAT_ACTIONS.includes("approve"));
check("an action is read from input", chatActionOf("hide") === "hide");
check("anything else is not an action", chatActionOf("nuke") === null && chatActionOf(1) === null);

section("Moderation transitions");

check("a pending shout can be approved", chatActionAllowed("pending", "approve"));
check("a hidden shout can be approved back", chatActionAllowed("hidden", "approve"));
check("a deleted shout cannot be approved back to the page", !chatActionAllowed("deleted", "approve"));
check("approving a visible shout is a harmless no-op", chatActionAllowed("visible", "approve"));
check("only a visible shout can be pinned — pin is a publish action", chatActionAllowed("visible", "pin") && !chatActionAllowed("pending", "pin") && !chatActionAllowed("hidden", "pin"));
check("unpinning is always allowed", (["visible", "pending", "hidden", "deleted"] as const).every((s) => chatActionAllowed(s, "unpin")));
check("hiding removes without publishing", chatActionAllowed("visible", "hide") && chatActionAllowed("pending", "hide"));
check("deleting is always allowed", chatActionAllowed("visible", "delete") && chatActionAllowed("deleted", "delete"));

section("The panel wires it up");

const migration = read("drizzle/0045_shoutbox.sql");
check("the migration adds the moderation state", /ADD COLUMN IF NOT EXISTS status/.test(migration));
check("it is safe to re-run", (migration.match(/IF NOT EXISTS/g) ?? []).length >= 5);
check(
  "old hidden rows keep their decision before the column is dropped",
  /UPDATE chat_messages SET status = 'hidden' WHERE hidden = true/.test(migration) &&
    /DROP COLUMN IF EXISTS hidden/.test(migration)
);
check(
  "the unused room columns go with it",
  /ALTER TABLE chat_messages DROP COLUMN IF EXISTS department/.test(migration) &&
    /ALTER TABLE stations DROP COLUMN IF EXISTS chat_departments/.test(migration)
);
check(
  "nothing in the panel reads or writes the dropped columns",
  !/\bdepartment\b|chatDepartments|chat_departments|ipHash|ip_hash/.test(
    ["src/lib/chat.ts", "src/lib/chat-rules.ts", "src/lib/schema.ts", "src/components/shoutbox.tsx", "src/components/chat-moderation.tsx", "src/app/api/stations/[id]/chat/route.ts", "src/app/api/stations/[id]/chat/moderate/route.ts", "src/app/s/[slug]/page.tsx"]
      .map(read)
      .join("\n")
      .replace(/^.*chat_messages\.department.*$/gm, "")
  )
);
check(
  "the box is off for existing stations on upgrade — a stale default is not consent",
  /ALTER COLUMN chat_enabled SET DEFAULT false/.test(migration) && /UPDATE stations SET chat_enabled = false/.test(migration)
);
check("pre-moderation is the default", /chat_moderation text NOT NULL DEFAULT 'all'/.test(migration));

const schema = read("src/lib/schema.ts");
check("the table is declared for typed access", schema.includes('"chat_messages"') && schema.includes("export const chatMessages"));
check("the station's switches are declared", schema.includes('chatEnabled: boolean("chat_enabled")') && schema.includes('chatModeration: text("chat_moderation")'));

const chatLib = read("src/lib/chat.ts");
check(
  "the public read filters on status = visible",
  /eq\(chatMessages\.status, "visible"\)/.test(chatLib)
);
check("only the owner queue reads pending or hidden rows", /inArray\(chatMessages\.status, \["pending", "hidden"\]\)/.test(chatLib));
check(
  "a moderator can only act on their own station's shout",
  /eq\(chatMessages\.id, id\), eq\(chatMessages\.stationId, stationId\)/.test(chatLib)
);
check("a delete keeps the row", /status: "deleted"/.test(chatLib));
check(
  "an invalid transition is refused before anything is written",
  chatLib.includes("chatActionAllowed(row.status, action)") && chatLib.includes('reason: "invalid"')
);
check(
  "the public shape carries no user id, status or moderation data",
  (() => {
    const body = chatLib.slice(chatLib.indexOf("export function publicShout"), chatLib.indexOf("listChat("));
    return !/userId|status|moderatedAt|ipHash/.test(body);
  })()
);

const chatRoute = read("src/app/api/stations/[id]/chat/route.ts");
check("the public route refuses a closed box", chatRoute.includes("shoutbox is closed"));
check("a shout is cleaned by the shared rule", chatRoute.includes("cleanChatBody("));
check("the slow mode is the rate-limit window", /windowMs: Math\.max\(settings\.slowMode, 1\) \* 1000/.test(chatRoute));
check("the visitor guard is the chat kind", /kind: "chat"/.test(chatRoute));
check("a pending shout is reported as waiting, not painted as live", chatRoute.includes("pending: row.status === \"pending\""));
check("the response is never cached", chatRoute.includes('"cache-control": "no-store"'));

const moderateRoute = read("src/app/api/stations/[id]/chat/moderate/route.ts");
check(
  "moderation is owner-only on both verbs",
  (moderateRoute.match(/canManageStation\(access\.role\)/g) ?? []).length === 2
);
const settingsRoute = read("src/app/api/stations/[id]/chat/settings/route.ts");
check("the switches are owner-only", settingsRoute.includes("canManageStation(access.role)"));

const page = read("src/app/s/[slug]/page.tsx");
check("the public page renders the box", page.includes("<Shoutbox"));
check("and only when the owner switched it on", /st\.chatEnabled \?/.test(page));
check(
  "the first paint is the same visible-only read as the poll",
  page.includes("listChat(st.id)") && page.includes("publicShout(row)")
);
check(
  "the owner's queue is on the Fans tab, and only for the owner",
  read("src/app/dashboard/stations/[id]/fans/page.tsx").includes("{isOwner ? <ChatModeration")
);
check(
  "the public component polls rather than holding a socket",
  read("src/components/shoutbox.tsx").includes("window.setInterval")
);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
