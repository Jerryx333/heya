import type { Server, Socket } from 'node:net';

export type LocalEndpoint = { kind: 'unix' | 'pipe'; address: string };
export type HcEndpointOptions = {
  session: string;
  home: string;
  env: NodeJS.ProcessEnv;
  configSocket?: string;
  ignoreEnvSocket?: boolean;
};
export type HcLaunch = { argv: string[]; promptDropped?: true };

export interface LocalIpc {
  hcEndpoint(options: HcEndpointOptions): LocalEndpoint;
  connect(endpoint: LocalEndpoint): Socket;
}

export interface Commands {
  readonly alwaysDefersFirstPrompt?: true;
  agentLaunch(argv: readonly string[], firstPrompt?: string, shell?: string, pathPrefix?: string): HcLaunch;
  findExecutable(name: string): string | undefined;
}

export interface HookListener {
  token?: string;
  listen(server: Server): Promise<void>;
  cleanup?(): void;
}

export interface HookIpc {
  listener(home: string): HookListener;
  connect(home: string): { socket: Socket; token?: string };
}

export interface PrivateFiles {
  protect(path: string, mode: number): void;
  write(path: string, content: string): void;
}
