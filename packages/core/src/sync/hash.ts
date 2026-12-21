import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { SYNC_CHECKSUM_BUCKET_COUNT } from "../protocol-lite.ts";
import { encodeUtf8 } from "./utf8.ts";

const PRIME64_1 = 11400714785074694791n;
const PRIME64_2 = 14029467366897019727n;
const PRIME64_3 = 1609587929392839161n;
const PRIME64_4 = 9650029242287828579n;
const PRIME64_5 = 2870177450012600261n;
const MASK64 = 0xffffffffffffffffn;
const MASK32 = 0xffffffffn;

function rotl64(value: bigint, bits: bigint): bigint {
  const masked = value & MASK64;
  return ((masked << bits) | (masked >> (64n - bits))) & MASK64;
}

function readU32LE(bytes: Uint8Array, offset: number): bigint {
  return (
    BigInt(bytes.at(offset) ?? 0) |
    (BigInt(bytes.at(offset + 1) ?? 0) << 8n) |
    (BigInt(bytes.at(offset + 2) ?? 0) << 16n) |
    (BigInt(bytes.at(offset + 3) ?? 0) << 24n)
  );
}

function readU64LE(bytes: Uint8Array, offset: number): bigint {
  return readU32LE(bytes, offset) | (readU32LE(bytes, offset + 4) << 32n);
}

function xxh64Round(acc: bigint, input: bigint): bigint {
  let next = (acc + ((input * PRIME64_2) & MASK64)) & MASK64;
  next = rotl64(next, 31n);
  return (next * PRIME64_1) & MASK64;
}

function xxh64MergeRound(acc: bigint, val: bigint): bigint {
  const merged = xxh64Round(0n, val);
  let next = acc ^ merged;
  next = ((next * PRIME64_1) + PRIME64_4) & MASK64;
  return next;
}

/**
 * Pure-JS SHA-256 hex digest with zero `crypto.subtle` dependency
 * (safe in iOS custom-scheme WebViews where `isSecureContext === false`).
 */
export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? encodeUtf8(input) : input;
  return bytesToHex(sha256(bytes));
}

/**
 * Deterministic pure-JS XXH64 (unsigned 64-bit BigInt) usable identically across Bun, Node, Web, and Mobile.
 */
export function xxhash64(input: string | Uint8Array, seed = 0n): bigint {
  const bytes = typeof input === "string" ? encodeUtf8(input) : input;
  const len = bytes.length;
  let offset = 0;
  let hash: bigint;

  if (len >= 32) {
    let v1 = (seed + PRIME64_1 + PRIME64_2) & MASK64;
    let v2 = (seed + PRIME64_2) & MASK64;
    let v3 = seed & MASK64;
    let v4 = (seed - PRIME64_1) & MASK64;
    const limit = len - 32;
    while (offset <= limit) {
      v1 = xxh64Round(v1, readU64LE(bytes, offset));
      v2 = xxh64Round(v2, readU64LE(bytes, offset + 8));
      v3 = xxh64Round(v3, readU64LE(bytes, offset + 16));
      v4 = xxh64Round(v4, readU64LE(bytes, offset + 24));
      offset += 32;
    }
    hash = (rotl64(v1, 1n) + rotl64(v2, 7n) + rotl64(v3, 12n) + rotl64(v4, 18n)) & MASK64;
    hash = xxh64MergeRound(hash, v1);
    hash = xxh64MergeRound(hash, v2);
    hash = xxh64MergeRound(hash, v3);
    hash = xxh64MergeRound(hash, v4);
  } else {
    hash = (seed + PRIME64_5) & MASK64;
  }

  hash = (hash + BigInt(len)) & MASK64;

  while (offset + 8 <= len) {
    const k1 = xxh64Round(0n, readU64LE(bytes, offset));
    hash ^= k1;
    hash = ((rotl64(hash, 27n) * PRIME64_1) + PRIME64_4) & MASK64;
    offset += 8;
  }

  if (offset + 4 <= len) {
    hash ^= (readU32LE(bytes, offset) * PRIME64_1) & MASK64;
    hash = ((rotl64(hash, 23n) * PRIME64_2) + PRIME64_3) & MASK64;
    offset += 4;
  }

  while (offset < len) {
    hash ^= (BigInt(bytes.at(offset) ?? 0) * PRIME64_5) & MASK64;
    hash = (rotl64(hash, 11n) * PRIME64_1) & MASK64;
    offset += 1;
  }

  hash ^= hash >> 33n;
  hash = (hash * PRIME64_2) & MASK64;
  hash ^= hash >> 29n;
  hash = (hash * PRIME64_3) & MASK64;
  hash ^= hash >> 32n;
  return hash & MASK64;
}

export interface SyncEntityChecksumParts {
  readonly bucket: number;
  readonly hashHi: number;
  readonly hashLo: number;
}

/**
 * Computes deterministic bucket [0..63] (keyed strictly by entityId for stable partitioning)
 * and unsigned 32-bit high/low checksum halves for `entityId:entitySeq`.
 */
export function computeSyncEntityChecksum(
  entityId: string,
  entitySeq: number,
): SyncEntityChecksumParts {
  const bucketHash = xxhash64(entityId);
  const bucket = Number(bucketHash % BigInt(SYNC_CHECKSUM_BUCKET_COUNT));
  const versionHash = xxhash64(`${entityId}:${entitySeq}`);
  const hashHi = Number((versionHash >> 32n) & MASK32);
  const hashLo = Number(versionHash & MASK32);
  return { bucket, hashHi, hashLo };
}
