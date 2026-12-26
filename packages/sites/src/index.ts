/**
 * Site integrations (ADR 0032, 0033): the bridge protocol, sign-in definitions, sign-in
 * detection, session cookies and redaction. Shared by the hub (`@scrapbook/core`) and the local
 * bridge (`apps/bridge`); no database or browser code here.
 */
export * from "./capability";
export * from "./capture";
export * from "./cookies";
export * from "./definition";
export * from "./detect";
export * from "./domains";
export * from "./outline";
export * from "./protocol";
export * from "./redact";
export * from "./snapshot";
export * from "./totp";
