// `/api/computer/*`: what another of the owner's computers may ask this one
// (docs/design/computers.md). Not the Heya device API: every request carries a
// `heya-computer-v1` signature by a host device of the account (peer.ts verifyPeer),
// and only the fixed messages below exist. Anything else is 404, never forwarded.
import type { AppHandler, AppRequest } from '../channels/app/http.ts';
import { NonceBook, verifyPeer, type PeerKey } from './peer.ts';
import type { ComputerStatus } from './types.ts';

export type PeerReply = { status: number; body: unknown };
export type PeerHandler = (from: string, body: unknown, request: AppRequest) => Promise<PeerReply> | PeerReply;

export type ComputerRoutesOptions = {
  status: () => ComputerStatus;
  onStatusPull?: (peer: string) => void;
  today?: PeerHandler;
  todayAllowed?: (device: string) => boolean;
  peerKey: (device: string) => PeerKey | undefined;
  now?: () => number;
  // More messages as the hand-off lands (tasks, events, borrow, stop); by `METHOD path`.
  handlers?: Record<string, PeerHandler>;
  // A request that passed verifyPeer: it is this computer saying it is alive, whatever the route.
  incompatible?: (device: string) => boolean;
  seen?: (device: string) => void;
};

// Request bodies a computer may send, by route (http.ts bodyLimits): a hand-off carries small files.
export const COMPUTER_BODY_LIMITS: Record<string, number> = { 'POST /api/computer/inbox': 40 * 1024 * 1024,
  'POST /api/computer/triage/mirror': 32 * 1024 * 1024, 'POST /api/computer/triage/handover': 32 * 1024 * 1024 };

export class ComputerRoutes {
  private readonly nonces = new NonceBook();
  private readonly options: ComputerRoutesOptions;
  private readonly table: Map<string, PeerHandler>;
  constructor(options: ComputerRoutesOptions) {
    this.options = options;
    this.table = new Map<string, PeerHandler>([
      ['GET /api/computer/status', from => { options.onStatusPull?.(from); return { status: 200, body: options.status() }; }],
      ['GET /api/computer/today', (from, body, request) => options.todayAllowed?.(from) === false
        ? { status: 403, body: { error: 'computer-disabled' } }
        : options.today?.(from, body, request) ?? { status: 404, body: { error: 'not-found' } }],
      ...Object.entries(options.handlers ?? {}),
    ]);
  }

  // For http.ts' route list (logging and body limits).
  names(): string[] { return [...this.table.keys()]; }
  matches(pathname: string): boolean { return pathname.startsWith('/api/computer/'); }

  readonly handle: AppHandler = async (request, response) => {
    const header = (name: string) => { const v = request.headers[name]; return typeof v === 'string' ? v : undefined; };
    const who = verifyPeer(header, request.method, request.path, request.body, (this.options.now ?? Date.now)(), this.options.peerKey, this.nonces);
    if ('error' in who) { response.error(who.error === 'revoked' ? 403 : 401, `computer-${who.error}`); return; }
    try { this.options.seen?.(who.device); } catch { /* Hearing it must not fail the request. */ }
    const handler = this.table.get(`${request.method} ${request.pathname}`);
    if (!handler) { response.error(404, 'not-found'); return; }
    if (request.pathname !== '/api/computer/status' && request.pathname !== '/api/computer/today' && this.options.incompatible?.(who.device)) {
      response.error(409, 'computer-protocol'); return;
    }
    let body: unknown;
    if (request.body.length) {
      try { body = JSON.parse(request.body.toString('utf8')); } catch { response.error(400, 'invalid'); return; }
    }
    try {
      const reply = await handler(who.device, body, request);
      response.json(reply.status, reply.body);
    } catch { response.error(500, 'internal'); }
  };
}
