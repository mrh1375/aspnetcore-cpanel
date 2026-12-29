'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const { basename, isAbsolute, join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const lsNode = global.LsNode ?? global.LitespeedNodeJS;
const hosted = lsNode || basename(module.parent?.filename ?? '') === 'lsnode.js';
const directory = join(__dirname, 'tmp', 'cpanel');
const socketPath = join(directory, 'http.sock');
const dotnet = process.env.DotnetPath || 'dotnet';
const env = {
    ...process.env,
    DOTNET_ENVIRONMENT: 'Production',
    ASPNETCORE_ENVIRONMENT: 'Production',
    ASPNETCORE_FORWARDEDHEADERS_ENABLED: 'false',
    DOTNET_PROCESSOR_COUNT: '1',
    DOTNET_EnableDiagnostics: '0',
    DOTNET_HOSTBUILDER__RELOADCONFIGONCHANGE: 'false',
    DOTNET_SYSTEM_NET_SOCKETS_THREAD_COUNT: '1',
};
for (const name of ['PORT', 'ASPNETCORE_URLS', 'DOTNET_URLS', 'URLS', 'CPanel__SocketPath',
    'ASPNETCORE_HTTP_PORTS', 'ASPNETCORE_HTTPS_PORTS', 'DOTNET_HTTP_PORTS', 'DOTNET_HTTPS_PORTS']) {
    delete env[name];
}

let assembly;
let hosts;
let worker;
let starting;
let child;
let stopping = false;
let ready = false;
const agent = new http.Agent({ keepAlive: true, maxFreeSockets: 2, timeout: 30000 });

function configuration() {
    if (!fs.lstatSync(join(__dirname, 'cpanel.entry')).isFile()) throw new Error('Invalid cpanel.entry.');
    const name = fs.readFileSync(join(__dirname, 'cpanel.entry'), 'utf8').trim();
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new Error('Invalid cpanel.entry.');
    assembly = join(__dirname, name + '.dll');
    for (const suffix of ['.dll', '.deps.json', '.runtimeconfig.json']) {
        if (!fs.lstatSync(join(__dirname, name + suffix)).isFile()) throw new Error('Missing published file.');
    }
    if (dotnet !== 'dotnet' && !isAbsolute(dotnet)) throw new Error('Set an absolute DotnetPath.');
    if (Buffer.byteLength(socketPath) > 107) throw new Error('Unix socket path longer than 107 bytes.');
    hosts = (env.AllowedHosts || '').toLowerCase().split(';').map(value => value.trim());
    if (!hosts.every(host => host.length <= 253 && host !== '0.0.0.0' &&
        host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) {
        throw new Error('Set AllowedHosts to the public DNS names, separated by semicolons.');
    }
    env.AllowedHosts = hosts.join(';');
    for (const path of [join(__dirname, 'tmp'), directory, join(directory, 'uploads')]) {
        fs.mkdirSync(path, { mode: 0o700, recursive: true });
        const info = fs.lstatSync(path);
        if (!info.isDirectory() || info.uid !== process.getuid()) throw new Error('Unsafe private directory.');
        fs.chmodSync(path, 0o700);
    }
    env.ASPNETCORE_TEMP = join(directory, 'uploads');
}

function maintenance() {
    const command = process.argv[2];
    const allowed = (env.MaintenanceCommands || '').split(';');
    if (process.argv.length !== 3 || !/^--[a-z][a-z0-9-]*$/.test(command) || !allowed.includes(command)) {
        throw new Error('Maintenance command not allowed.');
    }
    const result = spawnSync(dotnet, [assembly, command], { cwd: __dirname, env, stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
}

function endToEnd(headers) {
    const result = { ...headers };
    const tokens = (headers.connection || '').toLowerCase().split(',');
    for (const name of [...tokens, 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
        'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']) {
        delete result[name.trim()];
    }
    return result;
}

function unavailable(response) {
    if (response.destroyed) return;
    if (response.headersSent) return response.destroy();
    response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Backend unavailable.');
}

function proxy(request, response) {
    const headers = endToEnd(request.headers);
    for (const name of Object.keys(headers)) {
        if (name.startsWith('!~') || name.startsWith('x-forwarded-') || name.startsWith('x-cpanel-') ||
            name === 'forwarded' || name === 'expect') delete headers[name];
    }
    const address = request.socket.remoteAddress;
    if (address && address !== '127.0.0.1' && address !== '::ffff:127.0.0.1' && address !== '::1') {
        headers['x-cpanel-client'] = address;
    }
    const upstream = http.request({
        socketPath, path: request.url, method: request.method, headers, agent,
    }, reply => {
        response.writeHead(reply.statusCode, endToEnd(reply.headers));
        reply.on('error', () => response.destroy());
        reply.pipe(response);
    });
    upstream.setTimeout(30000, () => upstream.destroy(new Error('Backend timeout.')));
    upstream.on('error', () => unavailable(response));
    request.once('error', () => upstream.destroy());
    response.once('close', () => upstream.destroy());
    request.pipe(upstream);
}

const server = http.createServer((request, response) => {
    const host = request.headers.host?.toLowerCase().replace(/:443$/, '');
    if (stopping || !hosts.includes(host) || !request.url.startsWith('/') || request.url.startsWith('//')) {
        response.writeHead(stopping ? 503 : 400, { connection: 'close' });
        response.end();
        return;
    }
    if (request.url.split('?', 1)[0].toLowerCase() === '/.cpanel/worker') {
        response.writeHead(404);
        response.end();
        return;
    }
    if (worker) return proxy(request, response);
    ensureBackend().then(() => {
        if (!response.destroyed && !request.aborted && !stopping) proxy(request, response);
    }).catch(() => unavailable(response));
});

function stop(code) {
    if (stopping) return;
    stopping = true;
    const finish = () => {
        agent.destroy();
        worker?.destroy();
        // A different worker may have joined while the launching worker was stopping.
        if (code !== 0 && child && !ready) child.kill('SIGTERM');
        process.exit(code);
    };
    setTimeout(() => {
        server.closeAllConnections();
        finish();
    }, 5000).unref();
    server.close(finish);
}

function failed(error) {
    console.error('cPanel backend failed:', error.message);
    stop(1);
}

function watchHost() {
    const marker = join(__dirname, 'tmp', 'restart.txt');
    const listener = process.env.LSNODE_SOCKET;
    const identity = path => {
        try {
            return fs.lstatSync(path, { bigint: true, throwIfNoEntry: false });
        } catch {
            return undefined;
        }
    };
    const initial = identity(marker);
    const socket = listener && isAbsolute(listener) ? identity(listener) : undefined;
    const timer = setInterval(() => {
        const current = identity(marker);
        if (current && (current.ino !== initial?.ino || current.ctimeNs !== initial?.ctimeNs)) stop(0);
        if (socket?.isSocket()) {
            const active = identity(listener);
            if (active?.ino !== socket.ino || active.dev !== socket.dev) stop(0);
        }
    }, 1000);
    timer.unref();
    server.once('close', () => clearInterval(timer));
}

function connectWorker() {
    return new Promise((resolve, reject) => {
        const headers = { host: hosts[0], 'x-cpanel-worker': '1' };
        const request = http.get({ socketPath, path: '/.cpanel/worker', headers, agent: false }, reply => {
            if (reply.statusCode !== 200 || reply.headers['x-cpanel-worker'] !== '1' || stopping) {
                reply.destroy();
                reject(new Error('Worker handshake failed. Check app.UseCPanel().'));
                return;
            }
            request.setTimeout(0);
            worker = reply;
            ready = true;
            reply.on('error', () => reply.destroy());
            reply.once('close', () => {
                if (worker !== reply) return;
                worker = undefined;
                agent.destroy();
                if (!stopping) ensureBackend().catch(failed);
            });
            reply.resume();
            resolve(true);
        });
        request.setTimeout(5000, () => request.destroy(new Error('Worker handshake timeout.')));
        request.on('error', error => {
            if (['ENOENT', 'ECONNREFUSED', 'ECONNRESET'].includes(error.code)) resolve(false);
            else reject(error);
        });
    });
}

function launch(lock) {
    const entry = fs.lstatSync(socketPath, { throwIfNoEntry: false });
    if (entry) {
        if (!entry.isSocket()) throw new Error('Unexpected file in place of Unix socket.');
        fs.unlinkSync(socketPath);
    }
    const args = [assembly, '--urls', 'http://unix:' + socketPath];
    ready = false;
    child = spawn(dotnet, args, {
        cwd: __dirname, env: { ...env, CPanel__SocketPath: socketPath, CPanel__WatchWorkers: 'true' },
        detached: true, stdio: ['ignore', 'ignore', 'ignore', lock],
    });
    child.unref();
    child.once('error', failed);
    child.once('exit', () => {
        child = undefined;
        if (!ready && !stopping) failed(new Error('dotnet exited during startup.'));
    });
}

async function startBackend() {
    const deadline = performance.now() + 30000;
    let retryAfter = 0;
    while (!stopping && performance.now() < deadline) {
        if (await connectWorker()) return;
        if (!child && !stopping && performance.now() >= retryAfter) {
            // The child inherits the locked directory descriptor until it exits.
            const lock = fs.openSync(directory, 'r');
            try {
                const result = spawnSync('flock', ['-n', '-E', '75', '3'], {
                    stdio: ['ignore', 'ignore', 'ignore', lock],
                });
                if (result.error) throw result.error;
                if (result.status === 0) {
                    if (await connectWorker() || stopping) return;
                    launch(lock);
                } else if (result.status !== 75) throw new Error('flock failed.');
            } finally {
                fs.closeSync(lock);
            }
            retryAfter = performance.now() + 1000;
        }
        await delay(100);
    }
    if (!stopping) throw new Error('Backend startup timed out.');
}

function ensureBackend() {
    starting ??= startBackend().finally(() => { starting = undefined; });
    return starting;
}

function start() {
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT']) process.on(signal, () => stop(0));
    process.once('disconnect', () => stop(0));
    lsNode?.once?.('exit', () => stop(0));
    server.once('close', () => stop(0));
    server.on('error', failed);
    server.listen({ fd: 0 }, () => {
        if (stopping) return;
        watchHost();
        ensureBackend().catch(failed);
    });
}

try {
    configuration();
    if (hosted) start();
    else maintenance();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
