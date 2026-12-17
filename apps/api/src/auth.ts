import { randomBytes } from "node:crypto";
import { getAddress, verifyMessage } from "viem";
import type { Db } from "./db.js";
import { ApiError } from "./errors.js";

const SESSION_TTL = 60 * 60;
const NONCE_TTL = 10 * 60;
function loginChain() {
  const id = Number(process.env.COMMIT_CHAIN_ID || 1952);
  if (id !== 31337 && id !== 1952) throw new ApiError("CHAIN_UNAVAILABLE", "test networks only", 503);
  return id;
}

export function normalizeWallet(value: string): `0x${string}` {
  try {
    return getAddress(value);
  } catch {
    throw new ApiError("INVALID_INPUT", "invalid wallet");
  }
}

export async function issueNonce(db: Db, addressRaw: string, nowSec: number) {
  const address = normalizeWallet(addressRaw);
  const nonce = randomBytes(8).toString("hex");
  await db.query(`INSERT INTO auth_nonces (nonce, address, expires_at) VALUES ($1, $2, $3)`, [
    nonce,
    address,
    nowSec + NONCE_TTL,
  ]);
  return { nonce, address, expiresAt: nowSec + NONCE_TTL, chainId: loginChain() };
}

export function siweMessage(opts: {
  domain: string;
  address: string;
  uri: string;
  nonce: string;
  chainId: number;
  issuedAt: string;
  expirationTime: string;
}) {
  return `${opts.domain} wants you to sign in with your Ethereum account:\n${opts.address}\n\nCommit reservation login.\n\nURI: ${opts.uri}\nVersion: 1\nChain ID: ${opts.chainId}\nNonce: ${opts.nonce}\nIssued At: ${opts.issuedAt}\nExpiration Time: ${opts.expirationTime}`;
}

export async function verifyLogin(
  db: Db,
  nowSec: number,
  body: { message?: string; signature?: string },
) {
  const message = String(body.message || "");
  const signature = String(body.signature || "") as `0x${string}`;
  if (!message || !signature) throw new ApiError("INVALID_INPUT", "message and signature required");
  const nonce = /^Nonce: ([a-f0-9]{16})$/m.exec(message)?.[1];
  const addressLine = message.split("\n")[1]?.trim();
  if (!nonce || !addressLine) throw new ApiError("INVALID_INPUT", "SIWE message missing nonce or address");
  const address = normalizeWallet(addressLine);
  const origin = new URL(process.env.COMMIT_WEB_ORIGIN || "http://localhost:3000");
  const issuedAt = /^Issued At: ([^\n]+)$/m.exec(message)?.[1] || "";
  const expirationTime = /^Expiration Time: ([^\n]+)$/m.exec(message)?.[1] || "";
  const start = Date.parse(issuedAt) / 1000;
  const end = Date.parse(expirationTime) / 1000;
  const expected = siweMessage({
    domain: origin.host, uri: origin.origin, address, nonce, chainId: loginChain(), issuedAt, expirationTime,
  });
  const utc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
  if (message !== expected || !utc.test(issuedAt) || !utc.test(expirationTime) ||
      !Number.isFinite(start) || !Number.isFinite(end) || start > nowSec + 30 ||
      start < nowSec - NONCE_TTL - 30 || end <= nowSec || end <= start || end - start > SESSION_TTL + 1) {
    throw new ApiError("NOT_OWNER", "invalid sign-in scope or time", 401);
  }
  const row = await db.query<{ address: string; expires_at: string }>(
    `SELECT address, expires_at FROM auth_nonces WHERE nonce = $1`,
    [nonce],
  );
  const found = row.rows[0];
  if (!found) throw new ApiError("INVALID_INPUT", "unknown nonce");
  if (Number(found.expires_at) <= nowSec) throw new ApiError("QUOTE_EXPIRED", "nonce expired");
  if (found.address.toLowerCase() !== address.toLowerCase()) {
    throw new ApiError("NOT_OWNER", "nonce wallet mismatch", 401);
  }
  const ok = await verifyMessage({ address, message, signature }).catch(() => false);
  if (!ok) throw new ApiError("NOT_OWNER", "bad signature", 401);

  const sessionId = randomBytes(16).toString("hex");
  const expiresAt = Math.min(nowSec + SESSION_TTL, Math.floor(end));
  await db.transaction(async (tx) => {
    const used = await tx.query(
      `DELETE FROM auth_nonces WHERE nonce = $1 AND address = $2 AND expires_at > $3 RETURNING nonce`,
      [nonce, address, nowSec],
    );
    if (!used.rows.length) throw new ApiError("NOT_OWNER", "nonce already consumed", 401);
    await tx.query(`INSERT INTO sessions (id, wallet, expires_at, revoked) VALUES ($1, $2, $3, FALSE)`,
      [sessionId, address, expiresAt]);
  });
  return { sessionId, wallet: address, expiresAt };
}

export async function issueDevSession(db: Db, addressRaw: string, nowSec: number) {
  if (process.env.COMMIT_ALLOW_DEV_SESSION !== "1" || process.env.COMMIT_CHAIN_ID !== "31337" ||
      !["127.0.0.1", "localhost", "::1"].includes(process.env.COMMIT_BIND || "127.0.0.1")) {
    throw new ApiError("NOT_OWNER", "dev session disabled", 403);
  }
  const address = normalizeWallet(addressRaw);
  const sessionId = randomBytes(16).toString("hex");
  await db.query(`INSERT INTO sessions (id, wallet, expires_at, revoked) VALUES ($1, $2, $3, FALSE)`, [
    sessionId,
    address,
    nowSec + SESSION_TTL,
  ]);
  return { sessionId, wallet: address, expiresAt: nowSec + SESSION_TTL };
}

export async function sessionWallet(db: Db, sessionId: string | undefined, nowSec: number): Promise<`0x${string}`> {
  if (!sessionId) throw new ApiError("NOT_OWNER", "login required", 401);
  const row = await db.query<{ wallet: string; expires_at: string; revoked: boolean }>(
    `SELECT wallet, expires_at, revoked FROM sessions WHERE id = $1`,
    [sessionId],
  );
  const s = row.rows[0];
  if (!s || s.revoked) throw new ApiError("NOT_OWNER", "session invalid", 401);
  if (Number(s.expires_at) <= nowSec) throw new ApiError("NOT_OWNER", "session expired", 401);
  return normalizeWallet(s.wallet);
}
