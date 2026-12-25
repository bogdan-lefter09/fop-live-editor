// Runs FopServer.java as one long-lived Java process and sends it one generation at a time.
// No Electron imports, so the tests can drive it with a fake or a real Java process.
//
// Generations wait in a queue here, not in the server's stdin, so that:
// - a newer request for a workspace replaces its older one that hasn't started yet,
// - a running generation can be cancelled or time out: the server is killed and started again.
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';

export interface ServerLaunch {
  javaExe: string;
  args: string[];
  cwd: string;
}

export type GenerateOutcome =
  // The server answered: status "success" or "error", with diagnostics
  | { kind: 'response'; response: any }
  // A newer request for the same workspace came in before this one started
  | { kind: 'superseded' }
  | { kind: 'cancelled' }
  | { kind: 'timeout'; seconds: number }
  | { kind: 'outOfMemory' }
  // The server exited during the generation, or couldn't be started
  | { kind: 'serverFailed'; message: string };

export interface FopServerClientOptions {
  // Read again on every start, so a changed heap size applies on the next restart
  launch: () => ServerLaunch;
  // Read when a generation starts
  timeoutMs: () => number;
  startupTimeoutMs?: number;
  log?: (message: string) => void;
  spawnProcess?: (launch: ServerLaunch) => ChildProcessWithoutNullStreams;
}

interface Job {
  key: string;
  command: Record<string, unknown>;
  resolve: (outcome: GenerateOutcome) => void;
}

interface ServerProcess {
  child: ChildProcessWithoutNullStreams;
  ready: Promise<void>;
  // Set when this client killed or stopped it, so its exit isn't reported as a crash
  ending: boolean;
  stderrTail: string;
}

interface Active {
  job: Job;
  requestId: number | null;
  timer: NodeJS.Timeout | null;
}

const STDERR_TAIL = 2000;

const defaultSpawn = (launch: ServerLaunch) =>
  spawn(launch.javaExe, launch.args, { cwd: launch.cwd, windowsHide: true });

export class FopServerClient {
  private server: ServerProcess | null = null;
  private queue: Job[] = [];
  private active: Active | null = null;
  private nextRequestId = 0;
  private restartWhenIdle = false;
  private stopped = false;

  constructor(private readonly options: FopServerClientOptions) {}

  private log(message: string) {
    this.options.log?.(message);
  }

  /** Starts the server now, instead of on the first generation. Throws if it can't be spawned. */
  start(): void {
    this.stopped = false;
    this.ensureServer();
  }

  isRunning(): boolean {
    return this.server !== null;
  }

  /** Whether a generation for this workspace is running or waiting */
  isBusy(key: string): boolean {
    return this.active?.job.key === key || this.queue.some(job => job.key === key);
  }

  generate(key: string, command: Record<string, unknown>): Promise<GenerateOutcome> {
    return new Promise(resolve => {
      if (this.stopped) {
        resolve({ kind: 'serverFailed', message: 'The FOP server has been stopped.' });
        return;
      }
      // Only the newest waiting request per workspace is worth rendering
      this.queue = this.queue.filter(job => {
        if (job.key !== key) return true;
        job.resolve({ kind: 'superseded' });
        return false;
      });
      this.queue.push({ key, command, resolve });
      void this.pump();
    });
  }

  /** Cancels this workspace's running and waiting generations. Returns whether there were any. */
  cancel(key: string): boolean {
    let cancelled = false;
    this.queue = this.queue.filter(job => {
      if (job.key !== key) return true;
      job.resolve({ kind: 'cancelled' });
      cancelled = true;
      return false;
    });
    if (this.active?.job.key === key) {
      this.finishActive({ kind: 'cancelled' });
      this.log('Generation cancelled; restarting the FOP server.');
      this.restartServer();
      cancelled = true;
      void this.pump();
    }
    return cancelled;
  }

  /** Restarts the server once no generation is running, e.g. to apply a new heap size */
  restartWhenFree(): void {
    if (!this.server) return; // Started with the new settings when next needed
    if (this.active) {
      this.restartWhenIdle = true;
    } else {
      this.restartServer();
    }
  }

  /** Stops the server; waiting and running generations end as cancelled. Resolves once the process has exited. */
  stop(): Promise<void> {
    this.stopped = true;
    for (const job of this.queue.splice(0)) job.resolve({ kind: 'cancelled' });
    // A server busy with a generation may never read 'shutdown' (a stylesheet that loops forever)
    const busy = !!this.active;
    if (this.active) this.finishActive({ kind: 'cancelled' });
    const server = this.server;
    this.server = null;
    if (!server || server.child.exitCode !== null) return Promise.resolve();
    const exited = new Promise<void>(resolve => server.child.once('exit', () => resolve()));
    server.ending = true;
    if (busy) {
      // Kill it now: the app may exit before a delayed kill runs, and on Windows a child process
      // outlives its parent, so the Java process would keep running
      server.child.kill();
      return exited;
    }
    try {
      server.child.stdin.write(JSON.stringify({ action: 'shutdown', requestId: 0 }) + '\n');
    } catch {
      // Already gone
    }
    const kill = setTimeout(() => {
      if (server.child.exitCode === null) server.child.kill();
    }, 1000);
    kill.unref?.();
    return exited;
  }

  private ensureServer(): ServerProcess {
    if (this.server) return this.server;
    const launch = this.options.launch();
    const spawnProcess = this.options.spawnProcess ?? defaultSpawn;
    this.log('Starting FOP server...');
    const child = spawnProcess(launch);

    let markReady!: () => void;
    let markFailed!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      markReady = resolve;
      markFailed = reject;
    });
    ready.catch(() => {}); // Handled where it's awaited

    const server: ServerProcess = { child, ready, ending: false, stderrTail: '' };
    this.server = server;

    const startupTimer = setTimeout(() => {
      markFailed(new Error(`The FOP server didn't start within ${Math.round(this.startupTimeoutMs() / 1000)} seconds.`));
      this.killServer(server);
    }, this.startupTimeoutMs());

    let buffer = '';
    child.stdout.on('data', (data: Buffer) => {
      buffer += data.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('RESPONSE:')) continue;
        let response: any;
        try {
          response = JSON.parse(line.substring('RESPONSE:'.length));
        } catch (error) {
          this.log(`Couldn't parse a FOP server response: ${error}`);
          continue;
        }
        if (response.status === 'ready') {
          clearTimeout(startupTimer);
          this.log('FOP server ready.');
          markReady();
        } else if (this.server === server) {
          this.handleResponse(response);
        }
      }
    });

    child.stderr.on('data', (data: Buffer) => {
      server.stderrTail = (server.stderrTail + data.toString()).slice(-STDERR_TAIL);
    });

    // Writing to a server that is already gone. The exit below reports it; without a listener here the
    // error would be uncaught, and Electron stops the app with an error dialog.
    child.stdin.on('error', error => this.log(`Couldn't write to the FOP server: ${error.message}`));

    const onEnd = (description: string) => {
      clearTimeout(startupTimer);
      markFailed(new Error(this.describeExit(server, description)));
      if (this.server !== server) return; // Replaced already
      this.server = null;
      if (server.ending) return;
      this.log(`FOP server stopped unexpectedly: ${description}`);
      if (this.active?.requestId != null) {
        this.finishActive({ kind: 'serverFailed', message: this.describeExit(server, description) });
        void this.pump();
      }
    };
    child.on('exit', code => onEnd(`exit code ${code}`));
    child.on('error', error => onEnd(error.message));

    return server;
  }

  private describeExit(server: ServerProcess, description: string): string {
    const stderr = server.stderrTail.trim();
    return `The FOP server stopped unexpectedly (${description}).${stderr ? `\n${stderr}` : ''}`;
  }

  private startupTimeoutMs(): number {
    return this.options.startupTimeoutMs ?? 30_000;
  }

  private killServer(server: ServerProcess) {
    server.ending = true;
    if (this.server === server) this.server = null;
    if (server.child.exitCode === null) server.child.kill();
  }

  private restartServer() {
    this.restartWhenIdle = false;
    if (this.server) this.killServer(this.server);
    if (this.stopped) return;
    try {
      this.ensureServer();
    } catch (error) {
      this.log(`Couldn't restart the FOP server: ${error}`);
    }
  }

  private finishActive(outcome: GenerateOutcome) {
    const active = this.active;
    if (!active) return;
    if (active.timer) clearTimeout(active.timer);
    this.active = null;
    active.job.resolve(outcome);
  }

  private handleResponse(response: any) {
    const active = this.active;
    if (!active || response.requestId !== active.requestId) return; // A stale or unrelated reply
    if (response.outOfMemory) {
      this.finishActive({ kind: 'outOfMemory' });
      this.log('FOP ran out of memory; restarting the FOP server.');
      this.restartServer();
    } else {
      this.finishActive({ kind: 'response', response });
      if (this.restartWhenIdle) this.restartServer();
    }
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.active || this.queue.length === 0) return;
    const job = this.queue.shift()!;
    const active: Active = { job, requestId: null, timer: null };
    this.active = active;

    let server: ServerProcess;
    try {
      server = this.ensureServer();
      await server.ready;
    } catch (error: any) {
      if (this.active === active) {
        this.finishActive({ kind: 'serverFailed', message: error?.message ?? String(error) });
        void this.pump();
      }
      return;
    }
    // Cancelled or stopped while the server was starting
    if (this.active !== active) return;
    if (this.server !== server) {
      // Replaced while starting (a cancel of another workspace's job, for example): try again
      this.active = null;
      this.queue.unshift(job);
      void this.pump();
      return;
    }

    const requestId = ++this.nextRequestId;
    active.requestId = requestId;
    const timeoutMs = this.options.timeoutMs();
    active.timer = setTimeout(() => {
      if (this.active !== active) return;
      const seconds = Math.round(timeoutMs / 1000);
      this.finishActive({ kind: 'timeout', seconds });
      this.log(`Generation timed out after ${seconds} s; restarting the FOP server.`);
      this.restartServer();
      void this.pump();
    }, timeoutMs);
    server.child.stdin.write(JSON.stringify({ ...job.command, requestId }) + '\n');
  }
}
