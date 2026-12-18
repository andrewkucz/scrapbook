/**
 * TOTP (RFC 6238) codes from a base32 secret: the owner's own second factor, stored on a login
 * account so a re-sign-in can finish without them. Not a way around anyone else's MFA.
 */
import { createHmac } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function decodeBase32(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error("The TOTP secret isn't base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Accepts a bare base32 secret or an `otpauth://` URI and returns the secret. */
export function totpSecretFrom(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("otpauth://")) {
    const secret = new URL(trimmed).searchParams.get("secret");
    if (!secret) throw new Error("The otpauth URI has no secret");
    return secret;
  }
  return trimmed;
}

/** The 6-digit code for `time` (ms), 30-second steps, HMAC-SHA1. */
export function totp(secret: string, time = Date.now(), digits = 6, stepSeconds = 30): string {
  const key = decodeBase32(totpSecretFrom(secret));
  const counter = Math.floor(time / 1000 / stepSeconds);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", key).update(msg).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const code =
    ((hmac[offset]! & 0x7f) << 24) |
    (hmac[offset + 1]! << 16) |
    (hmac[offset + 2]! << 8) |
    hmac[offset + 3]!;
  return String(code % 10 ** digits).padStart(digits, "0");
}
