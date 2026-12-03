import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import os from 'node:os';
import { basename, join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const installPath = require.resolve('node-gyp/lib/install.js');
const consumer = createRequire(installPath);
const createGyp = require('node-gyp');
const gracefulFs = consumer('graceful-fs');
const log = consumer('./log');
const tar = consumer('tar');
const version = '24.22.3';
const archiveName = `node-v${version}-headers.tar.gz`;
const archiveTempName = '.node-gyp-headers.tar.gz';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('patched node-gyp installs file and HTTP headers with tar 8', { timeout: 30000 }, async t => {
  assert.equal(createGyp().version, '13.0.1');
  assert.equal(consumer('tar/package.json').version, '8.1.0');

  const scratch = await mkdtemp(join(os.tmpdir(), 'nwui-node-gyp-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const headerDir = join(scratch, 'node');
  const files = ['node.h', 'config.gypi', 'ignored.txt'];
  await mkdir(headerDir);
  for (const file of files) await writeFile(join(headerDir, file), file);
  const tarball = join(scratch, archiveName);
  await tar.create({ cwd: scratch, file: tarball }, files.map(file => `node/${file}`));
  const uncompressed = await readFile(tarball);
  const archive = gzipSync(uncompressed);
  const invalidHeader = Buffer.from(uncompressed);
  const headerOffset = invalidHeader.indexOf('node/config.gypi');
  assert.ok(headerOffset > 0);
  invalidHeader[headerOffset] = 'N'.charCodeAt(0);
  await writeFile(tarball, archive);
  const ignoredTar = join(scratch, 'ignored.tar');
  await tar.create({ cwd: scratch, file: ignoredTar }, ['node/ignored.txt']);

  for (const [name, options] of [
    ['HTTP archive', {}],
    ['local archive', { local: true }],
    ['wrong SHA256', { sha: digest(uncompressed), error: /not match remote/ }],
    ['missing SHA256', { sha: '', error: /not match remote undefined/ }],
    ['incomplete HTTP response', { cutoff: true, error: /terminated|socket|fetch failed/ }],
    ['HTTP error', { httpError: true, error: /404 response downloading/ }],
    ['invalid gzip', { bytes: Buffer.from([0x1f, 0x8b, 0x08, 0xe0, 0, 0]), error: /TAR_|zlib|gzip|extract|header|unexpected/i }],
    ['truncated tar entry', { bytes: gzipSync(uncompressed.subarray(0, 512)), error: /TAR_|extract|truncat/i }],
    ['invalid header checksum', { bytes: gzipSync(invalidHeader), error: /fatal problem while downloading\/extracting/, warning: true }],
    ['zero matching entries', { bytes: gzipSync(await readFile(ignoredTar)), error: /fatal problem while downloading\/extracting/ }],
    ['archive write failure', { fault: 'ENOSPC', error: { code: 'ENOSPC' } }],
    ['archive unlink failure', { fault: 'EPERM', error: { code: 'EPERM' } }],
  ]) {
    await t.test(name, async subtest => {
      const temp = await mkdtemp(join(scratch, 'os-temp-'));
      subtest.mock.method(os, 'tmpdir', () => temp);
      const extractionWarnings = options.warning && subtest.mock.method(log, 'error');
      if (options.fault === 'EPERM') {
        const unlink = gracefulFs.promises.unlink;
        subtest.mock.method(gracefulFs.promises, 'unlink', async file => {
          if (basename(file) !== archiveTempName) return unlink(file);
          throw Object.assign(new Error('test archive unlink failure'), { code: 'EPERM' });
        });
      }
      if (options.fault === 'ENOSPC') {
        const createWriteStream = gracefulFs.createWriteStream;
        subtest.mock.method(gracefulFs, 'createWriteStream', (file, flags) => {
          if (basename(file) !== archiveTempName) return createWriteStream(file, flags);
          assert.equal(flags.flags, 'wx');
          return new Writable({
            write(_chunk, _encoding, callback) {
              callback(Object.assign(new Error('test archive write failure'), { code: 'ENOSPC' }));
            },
          });
        });
      }
      // The installer captures createWriteStream when the module is first loaded.
      delete require.cache[installPath];
      const bytes = options.bytes ?? archive;
      const server = createServer((request, response) => {
        if (request.url === `/v${version}/SHASUMS256.txt`) {
          response.end(`${options.sha ?? digest(bytes)}  ${archiveName}\n`);
        } else if (request.url !== `/v${version}/${archiveName}` || options.httpError) {
          response.writeHead(404).end();
        } else if (options.cutoff) {
          response.writeHead(200, { 'content-length': bytes.length });
          response.write(bytes.subarray(0, 20), () => response.destroy());
        } else {
          response.end(bytes);
        }
      }).listen(0, '127.0.0.1');
      subtest.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      }));
      await once(server, 'listening');

      const gyp = createGyp();
      gyp.devDir = join(temp, 'dev');
      gyp.opts = {
        'dist-url': `http://127.0.0.1:${server.address().port}`,
        noproxy: '127.0.0.1',
        ...(options.local ? { tarball } : {}),
      };
      const installed = join(gyp.devDir, version);
      if (options.error) {
        await assert.rejects(gyp.commands.install([version]), options.error);
        if (extractionWarnings) {
          assert.ok(extractionWarnings.mock.calls.some(({ arguments: [message] }) => message === 'error while extracting tarball'));
        }
        await assert.rejects(readdir(installed), { code: 'ENOENT' });
      } else {
        await gyp.commands.install([version]);
        assert.deepEqual((await readdir(installed)).sort(), ['config.gypi', 'installVersion', 'node.h']);
        assert.equal(await readFile(join(installed, 'node.h'), 'utf8'), 'node.h');
        assert.equal(await readFile(join(installed, 'config.gypi'), 'utf8'), 'config.gypi');
      }
      assert.deepEqual(await readdir(temp), ['dev']);
    });
  }
});
