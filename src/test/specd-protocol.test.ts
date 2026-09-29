import assert from "node:assert/strict";
import test from "node:test";

import {
  decodeJsonRpcRequest,
  JsonLineFrameDecoder,
  SPEC_D_MAX_FRAME_BYTES,
  SpecdRpcError,
} from "../specd-protocol.js";

test("JSON-RPC decoder handles split, coalesced, CRLF, and truncated frames", () => {
  const decoder = new JsonLineFrameDecoder();
  assert.deepEqual(decoder.push(Buffer.from('{"jsonrpc":"2.0",')), []);
  assert.deepEqual(
    decoder.push(Buffer.from('"id":1,"method":"check"}\r\n{"jsonrpc":"2.0"}')),
    [Buffer.from('{"jsonrpc":"2.0","id":1,"method":"check"}')],
  );
  assert.deepEqual(decoder.finish(), Buffer.from('{"jsonrpc":"2.0"}'));
});

test("JSON-RPC distinguishes an absent notification id from explicit null", () => {
  assert.equal(
    Object.hasOwn(
      decodeJsonRpcRequest({ jsonrpc: "2.0", method: "files/changed" }),
      "id",
    ),
    false,
  );
  assert.equal(
    Object.hasOwn(
      decodeJsonRpcRequest({ jsonrpc: "2.0", method: "health", id: null }),
      "id",
    ),
    true,
  );
});

test("JSON-RPC rejects invalid request ids with the standard invalid-request code", () => {
  assert.throws(
    () => decodeJsonRpcRequest({ jsonrpc: "2.0", method: "health", id: {} }),
    (error: unknown) => error instanceof SpecdRpcError && error.code === -32600,
  );
});

test("JSON-RPC frame limit includes the terminating LF byte", () => {
  const accepted = new JsonLineFrameDecoder();
  assert.deepEqual(
    accepted.push(
      Buffer.concat([
        Buffer.alloc(SPEC_D_MAX_FRAME_BYTES - 1, 0x78),
        Buffer.from("\n"),
      ]),
    ),
    [Buffer.alloc(SPEC_D_MAX_FRAME_BYTES - 1, 0x78)],
  );

  const rejected = new JsonLineFrameDecoder();
  assert.throws(
    () =>
      rejected.push(
        Buffer.concat([
          Buffer.alloc(SPEC_D_MAX_FRAME_BYTES, 0x78),
          Buffer.from("\n"),
        ]),
      ),
    (error: unknown) => error instanceof SpecdRpcError && error.code === -32010,
  );
});
