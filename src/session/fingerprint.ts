/** Versioned UTF-16 integrity checksum, not authentication or a content identity.
 * Four 32-bit lanes plus length avoid relying on the legacy translation's 32-bit key.
 * Anchors additionally verify source text, paragraph IDs, and branch ancestry.
 */
export function sourceFingerprint(text: string): string {
  let a = 0x811c9dc5, b = 0x9e3779b9, c = 0x85ebca6b, d = 0xc2b2ae35;
  for (let i = 0; i < text.length; i++) {
    const n = text.charCodeAt(i);
    a = Math.imul(a ^ n, 0x01000193);
    b = Math.imul(b ^ n, 0x85ebca6b);
    c = Math.imul(c ^ n, 0xc2b2ae35);
    d = Math.imul(d ^ n, 0x27d4eb2d);
  }
  return "f1:" + text.length + ":" + [a, b, c, d].map(n => (n >>> 0).toString(16).padStart(8, "0")).join("");
}
