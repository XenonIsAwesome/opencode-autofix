// Which comments of a thread are news (spec SPEC-notifications D4 to D6). Comments are told apart by their note id, never by `updated_at`.
import { createHash } from "node:crypto";
import { MARKER, stripMarker } from "./detect";
import type { Thread } from "./provider";

/** What is remembered about one thread of a merge request. */
export interface ThreadRecord {
  /** highest note id that was handled (delivered or muted); ids only grow, so a note above it is new */
  max: number;
  /** text hashes of handled notes, to notice an edit */
  hashes: Record<string, string>;
  resolved?: boolean;
  /** it was resolved and is open again, and that is to be sent (resend.onReopen) */
  reopened?: boolean;
}
export interface Resend { onReopen: boolean; onEdit: boolean }
export const NO_RESEND: Resend = { onReopen: false, onEdit: false };
export interface NoteRef { id: number; hash: string; marker: boolean }

export const noteHash = (body: string) => createHash("sha256").update(stripMarker(body)).digest("hex").slice(0, 16);
export const noteRefs = (t: Thread): NoteRef[] => t.notes.map((n) => ({ id: n.id, hash: noteHash(n.body), marker: n.body.includes(MARKER) }));

/** The note ids that entries of versions before 0.2 recorded as handled (`note:<id>:<updatedAt>`). */
export const legacyNoteIds = (handled: Iterable<string>) => new Set([...handled].flatMap((h) => { const m = /^note:(\d+):/.exec(h); return m ? [Number(m[1])] : []; }));

/** The record of a thread after looking at it. Marks nothing as handled: it starts the record and follows resolving. */
export function observeThread(before: ThreadRecord | undefined, t: Thread, legacy: ReadonlySet<number>, resend: Resend): ThreadRecord {
  const refs = noteRefs(t);
  // A thread never seen before: our own reply (marker) means what came before it was dealt with, as does anything an older version delivered.
  const r: ThreadRecord = before ? { ...before, hashes: { ...before.hashes } } : { max: Math.max(0, ...refs.filter((n) => n.marker || legacy.has(n.id)).map((n) => n.id)), hashes: {} };
  if (t.resolved) r.reopened = false;
  else if (before?.resolved && resend.onReopen && r.max > 0) r.reopened = true;
  r.resolved = t.resolved;
  // With edits not resent, keep the hashes current, so switching that on later does not replay old edits.
  for (const n of refs) if (!n.marker && n.id <= r.max && (r.hashes[n.id] === undefined || !resend.onEdit)) r.hashes[n.id] = n.hash;
  return r;
}

/** Why a thread is to be sent now, or undefined when nothing about it is news. */
export function news(r: ThreadRecord, notes: readonly NoteRef[], resend: Resend): { fresh: number[]; edited: number[]; reopened: boolean } | undefined {
  const fresh = notes.filter((n) => !n.marker && n.id > r.max).map((n) => n.id);
  const edited = resend.onEdit ? notes.filter((n) => !n.marker && n.id <= r.max && r.hashes[n.id] !== undefined && r.hashes[n.id] !== n.hash).map((n) => n.id) : [];
  const reopened = resend.onReopen && !!r.reopened;
  return fresh.length || edited.length || reopened ? { fresh, edited, reopened } : undefined;
}

/** Everything in these notes is handled now. */
export function markThread(r: ThreadRecord, notes: readonly NoteRef[]): ThreadRecord {
  const hashes = { ...r.hashes };
  for (const n of notes) if (!n.marker) hashes[n.id] = n.hash;
  return { ...r, max: Math.max(r.max, ...notes.map((n) => n.id)), hashes, reopened: false };
}
