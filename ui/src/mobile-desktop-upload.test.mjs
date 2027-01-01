import test from "node:test";
import assert from "node:assert/strict";

globalThis.location = { pathname: "/" };

const {
  uploadDesktopPhoto,
  uploadDesktopPhotoBatch,
} = await import("./mobile-cli/desktop-photo-upload.mjs");

test("uploadDesktopPhoto chunks payload, reports progress, and finishes cleanly (#1007)", async () => {
  const bytes = new Uint8Array(10000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i & 0xff;
  const calls = [];
  const progress = [];

  const request = async (path, { body }) => {
    calls.push({ path, op: body.op, offset: body.offset, size: body.size });
    if (body.op === "start") return { upload_id: "up-1", chunk_size: 4096 };
    if (body.op === "chunk") return { upload_id: "up-1", received: body.offset + Buffer.from(body.data, "base64").length };
    if (body.op === "finish") return { ok: true };
    throw new Error("unexpected op " + body.op);
  };

  await uploadDesktopPhoto({
    sessionId: "sess-1",
    bytes,
    request,
    onProgress: p => progress.push(Math.round(p * 100)),
  });

  assert.deepEqual(calls.map(c => c.op), ["start", "chunk", "chunk", "chunk", "finish"]);
  assert.deepEqual(calls.filter(c => c.op === "chunk").map(c => c.offset), [0, 4096, 8192]);
  assert.equal(progress.at(-1), 100);
});

test("uploadDesktopPhoto cancels server staging when aborted mid-upload (#1007)", async () => {
  const bytes = new Uint8Array(12000);
  const controller = new AbortController();
  const ops = [];

  const request = async (_path, { body }) => {
    ops.push(body.op);
    if (body.op === "start") return { upload_id: "up-2", chunk_size: 4096 };
    if (body.op === "chunk") {
      controller.abort();
      return { upload_id: "up-2", received: body.offset + 4096 };
    }
    if (body.op === "cancel") return { ok: true };
    throw new Error("unexpected op " + body.op);
  };

  await assert.rejects(
    uploadDesktopPhoto({ sessionId: "sess-1", bytes, request, signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.deepEqual(ops, ["start", "chunk", "cancel"]);
});

test("uploadDesktopPhotoBatch preserves failed tail for retry (#1007)", async () => {
  let failOnce = true;
  const completedIDs = [];
  const request = async (_path, { body }) => {
    if (body.op === "start") return { upload_id: "up-" + body.size, chunk_size: 4096 };
    if (body.op === "chunk") {
      if (body.upload_id === "up-200" && failOnce) {
        failOnce = false;
        throw new Error("临时断网");
      }
      return { upload_id: body.upload_id, received: body.offset + Buffer.from(body.data, "base64").length };
    }
    if (body.op === "finish") {
      completedIDs.push(body.upload_id);
      return { ok: true };
    }
    if (body.op === "cancel") return { ok: true };
    throw new Error("unexpected op");
  };

  const items = [
    { name: "a.png", bytes: new Uint8Array(100) },
    { name: "b.png", bytes: new Uint8Array(200) },
    { name: "c.png", bytes: new Uint8Array(300) },
  ];
  const first = await uploadDesktopPhotoBatch({ sessionId: "sess-1", items, request, settleMs: 0 });
  assert.equal(first.completed, 1);
  assert.equal(first.remaining.length, 2);
  assert.equal(first.error, "临时断网");

  // Retry only remaining items.
  const retry = await uploadDesktopPhotoBatch({ sessionId: "sess-1", items: first.remaining, request, settleMs: 0 });
  assert.equal(retry.completed, 2);
  assert.equal(retry.remaining.length, 0);
  assert.equal(retry.error, "");
  assert.deepEqual(completedIDs, ["up-100", "up-200", "up-300"]);
});

for (const status of [undefined, 408, 409, 502]) {
  test(`lost or ambiguous photo finish receipt (${status}) is never replayed automatically`, async t => {
    const delivered = [];
    const items = ["first.png", "second.png"].map(name => ({ name, bytes: new Uint8Array(10) }));
    let nextID = 0;
    t.mock.method(globalThis, "fetch", async (_path, options) => {
      const body = JSON.parse(options.body);
      if (body.op === "start") return Response.json({ upload_id: "upload-" + ++nextID });
      if (body.op === "finish") {
        delivered.push(body.upload_id);
        if (delivered.length === 1) {
          if (!status) throw new Error("lost finish response");
          return new Response("interrupted", { status });
        }
      }
      return Response.json({ ok: true });
    });
    const result = await uploadDesktopPhotoBatch({ sessionId: "fixture", items, settleMs: 0 });
    assert.deepEqual(result.remaining, [items[1]]);
    assert.equal(result.uncertainItem, items[0]);
    assert.match(result.error, /first\.png/);
    await uploadDesktopPhotoBatch({ sessionId: "fixture", items: result.remaining, settleMs: 0 });
    assert.deepEqual(delivered, ["upload-1", "upload-2"]);
  });
}

for (const [operation, status] of [["chunk", undefined], ["start", 404], ["finish", 400], ["finish", 410], ["finish", 423]]) {
  test(`definite photo ${operation} failure (${status}) preserves the file for retry`, async t => {
    const items = ["first.png", "second.png"].map(name => ({ name, bytes: new Uint8Array(10) }));
    t.mock.method(globalThis, "fetch", async (_path, options) => {
      const { op } = JSON.parse(options.body);
      if (op === operation) {
        if (!status) throw new Error("lost chunk response");
        return new Response(status === 423 ? "请先解锁 Cage" : "请求已拒绝", { status });
      }
      return Response.json(op === "start" ? { upload_id: "id" } : { ok: true });
    });
    const result = await uploadDesktopPhotoBatch({ sessionId: "fixture", items, settleMs: 0 });
    assert.deepEqual(result.remaining, items);
    assert.equal(result.uncertainItem, undefined);
    assert.ok(result.error);
    if (status === 404) assert.match(result.error, /更新电脑端/);
    if (status === 423) assert.match(result.error, /解锁/);
  });
}

for (const status of [400, 423, 409]) {
  test(`finish status ${status} survives an interrupted error body`, async t => {
    const items = ["a.png", "b.png"].map(name => ({ name, bytes: new Uint8Array(10) }));
    t.mock.method(globalThis, "fetch", async (_path, options) => {
      const { op } = JSON.parse(options.body);
      if (op !== "finish") return Response.json(op === "start" ? { upload_id: "id" } : { ok: true });
      const body = new ReadableStream({ start(controller) { controller.error(new Error("interrupted")); } });
      return new Response(body, { status, headers: { "Content-Type": "text/plain" } });
    });
    const result = await uploadDesktopPhotoBatch({ sessionId: "fixture", items, settleMs: 0 });
    assert.deepEqual(result.remaining, status === 409 ? [items[1]] : items);
    assert.equal(result.uncertainItem, status === 409 ? items[0] : undefined);
    assert.match(result.error, status === 409 ? /远程对话/ : status === 423 ? /解锁/ : /400/);
  });
}

test("a missing middle receipt names the selection and gives only untouched photos to Continue", async () => {
  const items = [1, 2, 3].map(size => ({ name: "image.png", bytes: new Uint8Array(size) }));
  const delivered = [];
  const updates = [];
  const request = async (_, { body }) => {
    if (body.op === "start") return { upload_id: "up-" + body.size };
    if (body.op === "finish") {
      delivered.push(body.upload_id);
      if (body.upload_id === "up-2") return null;
    }
    return { ok: true };
  };
  const batch = { sessionId: "fixture", request, settleMs: 0 };
  const result = await uploadDesktopPhotoBatch({ ...batch, items, onUpdate: next => updates.push(next) });
  const notice = updates.at(-1);
  assert.equal(result.completed, 1);
  assert.match(notice.error, /第 2 张.*image\.png/);
  assert.match(notice.error, /继续.*1 张/);
  assert.match(notice.error, /重新选择.*替换/);
  assert.deepEqual(notice.remaining, [items[2]]);
  const retry = await uploadDesktopPhotoBatch({ ...batch, items: notice.remaining });
  assert.equal(retry.completed, 1);
  assert.deepEqual(delivered, ["up-1", "up-2", "up-3"]);
});

test("Retry and Continue identify same-named photos by their original selection order", async () => {
  const items = [1, 2, 3].map(size => ({ name: "image.png", bytes: new Uint8Array(size) }));
  const attempts = [];
  const request = async (_, { body }) => {
    if (body.op === "start") return { upload_id: "up-" + body.size };
    if (body.op === "finish") {
      attempts.push(body.upload_id);
      if (attempts.length === 2) throw Object.assign(new Error("Rejected"), { status: 400 });
      if (attempts.length > 2) return null;
    }
    return { ok: true };
  };
  const batch = { sessionId: "fixture", request, settleMs: 0 };
  const rejected = await uploadDesktopPhotoBatch({ ...batch, items });
  const retry = await uploadDesktopPhotoBatch({ ...batch, items: rejected.remaining });
  assert.equal(retry.uncertainItem, items[1]);
  assert.match(retry.error, /第 2 张.*image\.png/);
  const last = await uploadDesktopPhotoBatch({ ...batch, items: retry.remaining });
  assert.equal(last.uncertainItem, items[2]);
  assert.match(last.error, /第 3 张.*image\.png/);
  assert.deepEqual(attempts, ["up-1", "up-2", "up-2", "up-3"]);
});

test("cancelling an in-flight finish never makes that photo safe to replay", async () => {
  const controller = new AbortController();
  const items = ["a", "b"].map(name => ({ name, bytes: new Uint8Array(5) }));
  const operations = [];
  const request = async (_, { body }) => {
    operations.push(body.op);
    if (body.op === "start") return { upload_id: "up-1" };
    if (body.op === "finish") {
      controller.abort();
      throw controller.signal.reason;
    }
    return { ok: true };
  };
  const result = await uploadDesktopPhotoBatch({ sessionId: "fixture", items, request, signal: controller.signal });
  assert.equal(result.aborted, true);
  assert.equal(result.completed, 0);
  assert.equal(result.uncertainItem, items[0]);
  assert.deepEqual(result.remaining, [items[1]]);
  assert.deepEqual(operations, ["start", "chunk", "finish", "cancel"]);
});

test("a malformed last receipt leaves no retry and directs the user to check before reselecting", async () => {
  const item = { name: "last.png", bytes: new Uint8Array(5) };
  const request = async (_, { body }) => body.op === "start" ? { upload_id: "up-1" } : { ok: "true" };
  const result = await uploadDesktopPhotoBatch({ sessionId: "fixture", items: [item], request });
  assert.equal(result.completed, 0);
  assert.equal(result.uncertainItem, item);
  assert.deepEqual(result.remaining, []);
  assert.match(result.error, /第 1 张.*last\.png.*远程对话.*重新选择/);
  assert.doesNotMatch(result.error, /继续|替换/);
});
