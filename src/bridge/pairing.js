/**
 * Pairing hub shared by the three bridges.
 *
 * An extension without the right token may open a socket and ask to be paired. It gets nothing
 * until an extension that already proved it holds a valid token approves the request, after the
 * user has compared the 6-digit code shown on both settings pages. Only then is the token of the
 * requesting source handed over.
 */

export const PAIR_REQUEST_TTL_MS = 10 * 60 * 1000;
const CODE_RE = /^\d{6}$/;

export function createPairingHub({ ttlMs = PAIR_REQUEST_TTL_MS } = {}) {
  const requests = new Map(); // sourceId -> request
  const approvers = new Map(); // sourceId -> { name, notify }
  let nextId = 1;

  const items = () => [...requests.values()].map(({ id, source, name, code }) => ({ id, source, name, code }));
  const approverNames = () => [...approvers.values()].map((a) => a.name);

  function publish() {
    const list = items();
    for (const a of approvers.values()) a.notify({ type: 'pair_requests', items: list });
    for (const r of requests.values()) r.send({ type: 'pair_pending', approvers: approverNames() });
  }

  function drop(request) {
    if (requests.get(request.source) !== request) return;
    clearTimeout(request.timer);
    requests.delete(request.source);
    publish();
  }

  return {
    /** An authenticated extension came online or went away. */
    setApprover(source, approver) {
      if (approver) approvers.set(source, approver);
      else approvers.delete(source);
      if (requests.size > 0) publish();
    },

    /**
     * @param {{ source: string, name: string, origin: string, code: string, token: string,
     *   send: (msg: object) => void, close: (code: number, reason: string) => void }} input
     * @returns {(() => void) | null} call when the socket closes; null when the request is refused
     */
    request({ source, name, origin, code, token, send, close }) {
      if (!token || !origin || !CODE_RE.test(String(code || ''))) return null;
      const current = requests.get(source);
      // A second extension may not push aside a request the user is already looking at.
      if (current && current.origin !== origin) return null;
      if (current) {
        requests.delete(source);
        clearTimeout(current.timer);
        current.close(4003, 'Replaced by a newer pairing request');
      }
      const request = { id: nextId, source, name, origin, code: String(code), token, send, close };
      nextId += 1;
      request.timer = setTimeout(() => {
        drop(request);
        close(4003, 'Pairing request expired');
      }, ttlMs);
      request.timer.unref?.();
      requests.set(source, request);
      publish();
      return () => drop(request);
    },

    /** Only ever called for sockets that completed the token handshake. */
    decide(ids, approve) {
      const wanted = new Set(Array.isArray(ids) ? ids : []);
      for (const request of [...requests.values()]) {
        if (!wanted.has(request.id)) continue;
        if (approve === true) request.send({ type: 'pair_grant', token: request.token });
        drop(request);
        request.close(approve === true ? 1000 : 4003, approve === true ? 'Paired' : 'Pairing declined');
      }
    },

    items,
  };
}
