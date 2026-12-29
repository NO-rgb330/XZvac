/** Shared rules for blob IDs and paths (section 11.2). */

export const BLOB_ID_RE = /^[a-f0-9]{16,64}$/;

export function isBlobId(id: string): boolean {
  return BLOB_ID_RE.test(id);
}

/** Relative (inside the xzvac OPFS folder) path of a blob: blobs/xx/<id>. */
export function blobRelPath(id: string): string {
  return `blobs/${id.slice(0, 2)}/${id}`;
}

export function shardOf(id: string): string {
  return id.slice(0, 2);
}
