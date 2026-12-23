import assert from "node:assert/strict";
import test from "node:test";
import { cloudDisplayId, cloudSyncState, desktopNoteStore, fromRow, mergeAccountNotes, noteFields, planLocalCopies, stopCloudSync, syncNotes } from "../src/cloud/noteSync.ts";

const first = "2026-11-21T01:00:00.000Z";
const later = "2026-11-21T02:00:00.000Z";
const latest = "2026-11-21T03:00:00.000Z";
const note = (id, changes = {}) => ({
  id, title: "메모", content: "**보존할 원문**\n", createdAt: first, updatedAt: first,
  deletedAt: null, isPinned: true, schemaVersion: 2, ...changes,
});
const row = (value) => ({ id: value.id, user_id: "owner", created_at: value.createdAt, ...noteFields(value) });

function stores(localNotes, remoteNotes) {
  const rows = new Map(remoteNotes.map((value) => [value.id, row(value)]));
  const local = {
    read: () => localNotes,
    merge: (incoming) => { localNotes = mergeAccountNotes(localNotes, incoming); },
  };
  const remote = {
    list: async () => [...rows.values()],
    insert: async (value) => {
      if (rows.has(value.id)) return false;
      rows.set(value.id, row(value));
      return true;
    },
    update: async (value, previous) => {
      if (rows.get(value.id) !== previous) return false;
      rows.set(value.id, { ...previous, ...noteFields(value) });
      return true;
    },
  };
  return { local, remote, rows };
}

const run = (local, remote) => syncNotes(remote, local, new AbortController().signal);

test("sync pushes offline edits, pulls remote edits and preserves Markdown and schema version", async () => {
  const offline = note("offline", { updatedAt: later });
  const cloud = note("cloud", { updatedAt: later, content: "# 원격" });
  const { local, remote, rows } = stores([offline, note("cloud")], [note("offline"), cloud]);
  await assert.rejects(run(local, { ...remote, list: async () => { throw new Error("offline"); } }), /offline/);
  assert.deepEqual(local.read()[0], offline);
  assert.equal(await run(local, remote), true);
  assert.deepEqual(local.read(), [offline, cloud]);
  assert.deepEqual(fromRow(rows.get("offline")), offline);
});

test("deletion wins in both directions even if the other PC edited later", async () => {
  const localDelete = note("local", { updatedAt: later, deletedAt: later });
  const remoteDelete = note("remote", { updatedAt: later, deletedAt: later });
  const { local, remote, rows } = stores(
    [localDelete, note("remote", { updatedAt: latest })],
    [note("local", { updatedAt: latest }), remoteDelete],
  );
  assert.equal(await run(local, remote), true);
  assert.deepEqual(local.read(), [localDelete, remoteDelete]);
  assert.equal(rows.get("local").deleted_at, later);
  assert.equal(rows.get("remote").deleted_at, later);
});

test("retries a concurrent remote update without overwriting it from an old read", async () => {
  const remoteEdit = note("shared", { updatedAt: latest, content: "다른 PC에서 수정" });
  const { local, remote, rows } = stores([note("shared", { updatedAt: later })], [note("shared")]);
  const racing = { ...remote, update: async (value, previous) => {
    rows.set(value.id, row(remoteEdit));
    return remote.update(value, previous);
  } };
  assert.equal(await run(local, racing), false);
  assert.equal(await run(local, remote), true);
  assert.deepEqual(local.read(), [remoteEdit]);
});

const storeWith = (notes) => ({ schemaVersion: 1, notes, selectedNoteId: null });

test("only the failed revision needs retry and an offline edit remains pending", () => {
  const saved = note("one");
  const edit = note("one", { updatedAt: later });
  const nextEdit = note("one", { updatedAt: latest });
  assert.equal(cloudSyncState(saved, saved, undefined, false), "synced");
  assert.equal(cloudSyncState(edit, saved, undefined, false), "offline");
  assert.equal(cloudSyncState(edit, saved, undefined, true), "pending");
  assert.equal(cloudSyncState(edit, saved, edit, true), "failed");
  assert.equal(cloudSyncState(edit, saved, edit, false), "offline");
  assert.equal(cloudSyncState(nextEdit, saved, edit, true), "pending");
  assert.equal(cloudSyncState(edit, edit, edit, true), "synced");
});

test("the combined list hides linked originals while preserving divergent legacy copies", () => {
  const local = storeWith([note("linked"), note("legacy"), note("divergent", { content: "로컬 버전" })]);
  const cloud = {
    ...storeWith([note("new-cloud", { content: "동기화된 버전" }), note("legacy"), note("divergent")]),
    links: { "new-cloud": { id: "linked", fingerprint: "initial-fingerprint" } },
  };
  assert.deepEqual(desktopNoteStore(local, cloud).notes.map((value) => value.id),
    ["divergent", cloudDisplayId("new-cloud"), cloudDisplayId("legacy"), cloudDisplayId("divergent")]);
  cloud.notes[0] = { ...cloud.notes[0], deletedAt: later };
  assert.equal(desktopNoteStore(local, cloud).notes[0].id, "linked");
});

test("stopping sync preserves the newest content locally before removing cloud content", async () => {
  const cached = note("shared");
  const cloud = note("shared", { content: "다른 PC의 최신 수정", updatedAt: later });
  const { remote, rows } = stores([], [cloud]);
  const persisted = [];
  const tombstones = [];
  const id = await stopCloudSync(cached, { ...remote, get: async () => rows.get("shared") },
    async (backup) => {
      assert.equal(rows.get("shared").deleted_at, null);
      persisted.push(backup);
      return backup.id;
    },
    async (tombstone) => { tombstones.push(tombstone); },
    new AbortController().signal);
  assert.equal(id, persisted[0].id);
  assert.equal(persisted[0].content, cloud.content);
  assert.equal(rows.get("shared").content, "");
  assert.ok(rows.get("shared").deleted_at);
  assert.equal(tombstones.length, 1);
});

test("a failed local backup or a cloud conflict does not confirm sync has stopped", async () => {
  const cached = note("shared");
  const { remote, rows } = stores([], [cached]);
  let updates = 0;
  const racing = { ...remote, get: async () => rows.get("shared"), update: async () => { updates++; return false; } };
  const signal = new AbortController().signal;
  const unexpected = async () => { assert.fail("Tombstone applied"); };
  await assert.rejects(stopCloudSync(cached, racing, async () => { throw Error("disk"); }, unexpected, signal), /disk/);
  assert.equal(updates, 0);
  await assert.rejects(stopCloudSync(cached, racing, async () => "backup", unexpected, signal), /changed/);
  assert.equal(updates, 1);
  assert.equal(rows.get("shared").deleted_at, null);
});

test("saving account notes at logout preserves differing local notes and skips duplicates on retry", async () => {
  const existing = note("common", { content: "로컬 편집" });
  const changed = note("common", { content: "계정 편집" });
  const shared = note("matching");
  const removed = note("deleted", { deletedAt: later });
  const source = [changed, shared, removed];
  const local = [existing, shared];
  const copies = await planLocalCopies(source, local, ["project", "owner"]);
  assert.equal(copies.length, 1);
  assert.notEqual(copies[0].id, existing.id);
  assert.deepEqual(copies[0], { ...changed, id: copies[0].id });
  assert.deepEqual(await planLocalCopies(source, [...local, ...copies], ["project", "owner"]), []);
  const otherAccountCopies = await planLocalCopies(source, [...local, ...copies], ["project", "other"]);
  assert.notEqual(otherAccountCopies[0].id, copies[0].id);
});

test("leaving an account during a fetch prevents applying its results", async () => {
  const { local, remote } = stores([], [note("remote")]);
  const lifetime = new AbortController();
  const inFlight = syncNotes(remote, local, lifetime.signal);
  lifetime.abort();
  await assert.rejects(inFlight, { name: "AbortError" });
  assert.deepEqual(local.read(), []);
});
