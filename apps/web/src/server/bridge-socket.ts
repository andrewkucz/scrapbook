/**
 * The bridge's WebSocket (ADR 0032). A bridge on someone's computer dials out to this endpoint
 * with its token; the hub then drives its browser with the command protocol in
 * `@scrapbook/sites/protocol`. The token names the workspace, so a bridge can only act for one.
 */
import { type BridgeConnection, recordBridgeHello, resolveBridgeToken } from "@scrapbook/core";
import type { BridgeIdentity } from "@scrapbook/core";
import { defineWebSocketHandler } from "nitro/h3";

import { boot, bridges, db } from "./services";

type BridgePeerContext = { identity?: BridgeIdentity; conn?: BridgeConnection };

export default defineWebSocketHandler({
  async upgrade(request) {
    await boot();
    const header = request.headers.get("authorization") ?? "";
    const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null;
    const identity = await resolveBridgeToken(db, token);
    if (!identity) {
      return new Response("Unknown or revoked bridge token", { status: 401 });
    }
    return { context: { identity } satisfies BridgePeerContext };
  },
  open(peer) {
    const ctx = peer.context as BridgePeerContext;
    if (!ctx.identity) {
      peer.close(1008, "Not authenticated");
      return;
    }
    const identity = ctx.identity;
    ctx.conn = bridges.connect(
      identity,
      {
        send: (text) => peer.send(text),
        close: (code, reason) => {
          peer.close(code, reason);
        },
      },
      {
        onHello: (hello) => {
          recordBridgeHello(db, identity, hello).catch((e) =>
            console.error("[bridge] couldn't record hello", e),
          );
        },
      },
    );
    console.log(`[bridge] "${identity.tokenName}" connected to ${identity.workspaceName}`);
  },
  message(peer, message) {
    (peer.context as BridgePeerContext).conn?.receive(message.text());
  },
  close(peer, details) {
    const ctx = peer.context as BridgePeerContext;
    if (!ctx.conn) return;
    bridges.disconnect(ctx.conn, details.reason || "The bridge disconnected");
    console.log(`[bridge] "${ctx.conn.identity.tokenName}" disconnected`);
  },
  error(peer, error) {
    console.error("[bridge] socket error", error);
    const ctx = peer.context as BridgePeerContext;
    if (ctx.conn) bridges.disconnect(ctx.conn, "The bridge's connection failed");
  },
});
