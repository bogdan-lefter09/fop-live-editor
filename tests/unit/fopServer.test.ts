import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import { FopServerClient, GenerateOutcome, ServerLaunch } from '../../src/main/fopServer';

// A stand-in for the Java process: records the commands it gets, and the test decides when it answers
class FakeServer extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exitCode: number | null = null;
  killed = false;
  commands: any[] = [];
  stdin = Object.assign(new EventEmitter(), {
    write: (line: string) => {
      this.commands.push(JSON.parse(line));
      return true;
    },
  });

  ready() {
    this.reply({ status: 'ready' });
  }

  reply(response: Record<string, unknown>) {
    this.stdout.emit('data', Buffer.from(`RESPONSE:${JSON.stringify(response)}\n`));
  }

  // Answers the command it got last
  succeed(extra: Record<string, unknown> = {}) {
    const last = this.commands[this.commands.length - 1];
    this.reply({ status: 'success', message: 'ok', requestId: last.requestId, ...extra });
  }

  kill() {
    this.killed = true;
    this.exit(null);
    return true;
  }

  exit(code: number | null) {
    this.exitCode = code ?? 1;
    this.emit('exit', code);
  }

  generates() {
    return this.commands.filter(c => c.action === 'generate');
  }
}

function setup(options: { timeoutMs?: number; heapMb?: () => number } = {}) {
  const servers: FakeServer[] = [];
  const launches: ServerLaunch[] = [];
  const client = new FopServerClient({
    launch: () => ({ javaExe: 'java', args: [`-Xmx${options.heapMb?.() ?? 512}m`], cwd: '.' }),
    timeoutMs: () => options.timeoutMs ?? 60_000,
    spawnProcess: launch => {
      launches.push(launch);
      const server = new FakeServer();
      servers.push(server);
      return server as any;
    },
  });
  const current = () => servers[servers.length - 1];
  return { client, servers, launches, current };
}

// Lets the client's promise chains (await server.ready, then the stdin write) run
const settle = () => new Promise(resolve => setImmediate(resolve));

const generate = (client: FopServerClient, key: string, xml = 'a.xml') => client.generate(key, { action: 'generate', xmlPath: xml });

describe('FopServerClient', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the server on the first generation and sends the command once it is ready', async () => {
    const { client, servers, current } = setup();
    const result = generate(client, 'w1');
    expect(servers).toHaveLength(1);
    await settle();
    expect(current().generates()).toHaveLength(0); // Not ready yet
    current().ready();
    await settle();
    expect(current().generates()).toHaveLength(1);
    current().succeed();
    const outcome = await result;
    expect(outcome).toMatchObject({ kind: 'response', response: { status: 'success' } });
  });

  it('sends one generation at a time', async () => {
    const { client, current } = setup();
    client.start();
    current().ready();
    const first = generate(client, 'w1');
    const second = generate(client, 'w2');
    await settle();
    expect(current().generates().map(c => c.xmlPath)).toEqual(['a.xml']);
    current().succeed();
    expect((await first).kind).toBe('response');
    await settle();
    expect(current().generates()).toHaveLength(2);
    current().succeed();
    expect((await second).kind).toBe('response');
  });

  it('renders once more, not five times, when five requests for a workspace arrive during a slow render', async () => {
    const { client, current } = setup();
    client.start();
    current().ready();
    const running = generate(client, 'w1', 'first.xml');
    await settle();
    const waiting = [1, 2, 3, 4, 5].map(n => generate(client, 'w1', `save${n}.xml`));
    await settle();

    // The four older waiting requests are dropped as soon as a newer one arrives
    const dropped = await Promise.all(waiting.slice(0, 4));
    expect(dropped.every(o => o.kind === 'superseded')).toBe(true);

    current().succeed();
    expect((await running).kind).toBe('response');
    await settle();
    current().succeed();
    expect((await waiting[4]).kind).toBe('response');
    expect(current().generates().map(c => c.xmlPath)).toEqual(['first.xml', 'save5.xml']);
  });

  it('keeps waiting requests of other workspaces', async () => {
    const { client, current } = setup();
    client.start();
    current().ready();
    void generate(client, 'w1');
    await settle();
    const other = generate(client, 'w2', 'other.xml');
    const newer = generate(client, 'w1', 'newer.xml');
    await settle();
    current().succeed();
    await settle();
    current().succeed();
    expect((await other).kind).toBe('response');
    await settle();
    current().succeed();
    expect((await newer).kind).toBe('response');
  });

  it('times out a generation, restarts the server and runs the next one on the new server', async () => {
    vi.useFakeTimers();
    const { client, servers, current } = setup({ timeoutMs: 5000 });
    client.start();
    current().ready();
    const slow = generate(client, 'w1', 'slow.xml');
    await vi.advanceTimersByTimeAsync(0);
    const next = generate(client, 'w2', 'next.xml');
    await vi.advanceTimersByTimeAsync(5000);

    expect(await slow).toEqual({ kind: 'timeout', seconds: 5 });
    expect(servers[0].killed).toBe(true);
    expect(servers).toHaveLength(2);
    servers[1].ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(servers[1].generates().map(c => c.xmlPath)).toEqual(['next.xml']);
    servers[1].succeed();
    expect((await next).kind).toBe('response');
    expect(current()).toBe(servers[1]);
  });

  it('ignores a late reply from a server it killed', async () => {
    vi.useFakeTimers();
    const { client, servers } = setup({ timeoutMs: 1000 });
    client.start();
    servers[0].ready();
    const slow = generate(client, 'w1');
    await vi.advanceTimersByTimeAsync(1000);
    expect((await slow).kind).toBe('timeout');
    servers[0].succeed(); // Too late; must not be taken as the answer to anything
    servers[1].ready();
    const next = generate(client, 'w1');
    await vi.advanceTimersByTimeAsync(0);
    servers[1].succeed({ message: 'from the new server' });
    expect(await next).toMatchObject({ kind: 'response', response: { message: 'from the new server' } });
  });

  it('cancels the running generation by restarting the server, and drops the waiting one', async () => {
    const { client, servers } = setup();
    client.start();
    servers[0].ready();
    const running = generate(client, 'w1');
    await settle();
    const waitingOther = generate(client, 'w2');
    expect(client.isBusy('w1')).toBe(true);

    expect(client.cancel('w1')).toBe(true);
    expect(await running).toEqual({ kind: 'cancelled' });
    expect(servers[0].killed).toBe(true);
    expect(client.isBusy('w1')).toBe(false);

    // Other workspaces carry on, on the new server
    servers[1].ready();
    await settle();
    servers[1].succeed();
    expect((await waitingOther).kind).toBe('response');
  });

  it('cancels a waiting generation without touching the running one', async () => {
    const { client, servers } = setup();
    client.start();
    servers[0].ready();
    const running = generate(client, 'w1');
    await settle();
    const waiting = generate(client, 'w2');
    expect(client.cancel('w2')).toBe(true);
    expect(await waiting).toEqual({ kind: 'cancelled' });
    expect(servers[0].killed).toBe(false);
    servers[0].succeed();
    expect((await running).kind).toBe('response');
  });

  it('returns false when there is nothing to cancel', () => {
    const { client } = setup();
    expect(client.cancel('w1')).toBe(false);
  });

  it('restarts the server after an out-of-memory reply', async () => {
    const { client, servers } = setup();
    client.start();
    servers[0].ready();
    const big = generate(client, 'w1');
    await settle();
    servers[0].succeed({ status: 'error', outOfMemory: true });
    expect(await big).toEqual({ kind: 'outOfMemory' });
    expect(servers[0].killed).toBe(true);
    expect(servers).toHaveLength(2);
  });

  it('reports a server that exits during a generation, with its stderr, and starts a new one for the next', async () => {
    const { client, servers } = setup();
    client.start();
    servers[0].ready();
    const running = generate(client, 'w1');
    await settle();
    servers[0].stderr.emit('data', Buffer.from('Exception in thread "main" java.lang.InternalError\n'));
    servers[0].exit(1);
    const outcome = await running;
    expect(outcome.kind).toBe('serverFailed');
    expect((outcome as Extract<GenerateOutcome, { kind: 'serverFailed' }>).message).toMatch(/exit code 1[\s\S]*InternalError/);

    const next = generate(client, 'w1');
    expect(servers).toHaveLength(2);
    servers[1].ready();
    await settle();
    servers[1].succeed();
    expect((await next).kind).toBe('response');
  });

  it('fails a generation when the server exits before it is ready', async () => {
    const { client, servers } = setup();
    const result = generate(client, 'w1');
    servers[0].exit(1);
    expect((await result).kind).toBe('serverFailed');
  });

  it('applies a new heap size by restarting once the running generation is done', async () => {
    let heap = 512;
    const { client, servers, launches } = setup({ heapMb: () => heap });
    client.start();
    servers[0].ready();
    const running = generate(client, 'w1');
    await settle();
    heap = 2048;
    client.restartWhenFree();
    expect(servers).toHaveLength(1); // Not while generating
    servers[0].succeed();
    expect((await running).kind).toBe('response');
    expect(servers[0].killed).toBe(true);
    expect(launches.map(l => l.args[0])).toEqual(['-Xmx512m', '-Xmx2048m']);
  });

  it('ends everything as cancelled when stopped', async () => {
    const { client, servers } = setup();
    client.start();
    servers[0].ready();
    const running = generate(client, 'w1');
    await settle();
    const waiting = generate(client, 'w2');
    client.stop();
    expect(await running).toEqual({ kind: 'cancelled' });
    expect(await waiting).toEqual({ kind: 'cancelled' });
    // Busy, perhaps in an endless loop that never reads stdin: killed at once, not asked to shut down
    expect(servers[0].killed).toBe(true);
    expect(servers[0].commands.some(c => c.action === 'shutdown')).toBe(false);
    expect((await generate(client, 'w1')).kind).toBe('serverFailed');
  });

  it('asks an idle server to shut down, and kills it only if it has not exited a second later', async () => {
    vi.useFakeTimers();
    const { client, servers } = setup();
    client.start();
    servers[0].ready();
    const stopped = client.stop();
    expect(servers[0].commands.map(c => c.action)).toEqual(['shutdown']);
    expect(servers[0].killed).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(servers[0].killed).toBe(true);
    await stopped;
  });

  it('survives a failed write to a server that is already gone', async () => {
    const { client, servers } = setup();
    client.start();
    const stopped = client.stop();
    // An 'error' event without a listener throws, which would be an uncaught error in the app
    expect(() => servers[0].stdin.emit('error', new Error('write EPIPE'))).not.toThrow();
    servers[0].exit(1);
    await stopped;
  });
});
