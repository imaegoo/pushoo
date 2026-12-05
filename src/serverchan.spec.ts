import * as assert from 'assert';
import * as http from 'http';
import axios, { AxiosRequestConfig, AxiosResponse } from 'axios';
import notice, { noticeServerChan } from './index';

interface CapturedRequest {
  url: string;
  data: any;
  config?: AxiosRequestConfig;
}

const MAX_KEY = 'scx-12345-AbCdEfGhIjKlMnOpQrStUvWx';
const SC3_KEY = 'sctp12345tAbCdEf';
const TURBO_KEY = 'SCT12345TAbCdEf';
const LEGACY_KEY = 'SCU12345TAbCdEf';

async function withMockedAxiosPost(
  fn: (calls: CapturedRequest[]) => Promise<void>,
) {
  const calls: CapturedRequest[] = [];
  const originalPost = axios.post;
  axios.post = (async (
    url: string,
    data?: any,
    config?: AxiosRequestConfig,
  ): Promise<AxiosResponse> => {
    calls.push({ url, data, config });
    return {
      data: { code: 0, message: '', data: { pushid: '10001' } },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: config || {},
    };
  }) as typeof axios.post;
  try {
    await fn(calls);
  } finally {
    axios.post = originalPost;
  }
}

async function testRouting() {
  await withMockedAxiosPost(async (calls) => {
    // 1. ServerChan Max: preserves exact case and trims whitespace
    const maxRes = await noticeServerChan({
      token: `  ${MAX_KEY}  `,
      title: 'Max Title',
      content: 'Hello Max',
    });
    assert.deepStrictEqual(maxRes, {
      code: 0,
      message: '',
      data: { pushid: '10001' },
    });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(
      calls[0].url,
      `https://12345.max.ft07.com/${MAX_KEY}.send`,
    );
    assert.strictEqual(
      calls[0].config?.headers?.['Content-Type'],
      'application/x-www-form-urlencoded',
    );
    const maxBody = new URLSearchParams(calls[0].data);
    assert.strictEqual(maxBody.get('title'), 'Max Title');
    assert.strictEqual(maxBody.get('desp'), 'Hello Max');

    // 2. ServerChan V3 (SC3)
    await noticeServerChan({
      token: SC3_KEY,
      title: 'SC3 Title',
      content: 'Hello SC3',
    });
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(
      calls[1].url,
      `https://12345.push.ft07.com/send/${SC3_KEY}.send`,
    );
    const sc3Body = new URLSearchParams(calls[1].data);
    assert.strictEqual(sc3Body.get('title'), 'SC3 Title');
    assert.strictEqual(sc3Body.get('desp'), 'Hello SC3');

    // 3. ServerChan Turbo (SCT)
    await noticeServerChan({
      token: TURBO_KEY,
      title: 'Turbo Title',
      content: 'Hello Turbo',
    });
    assert.strictEqual(calls.length, 3);
    assert.strictEqual(
      calls[2].url,
      `https://sctapi.ftqq.com/${TURBO_KEY}.send`,
    );
    const turboBody = new URLSearchParams(calls[2].data);
    assert.strictEqual(turboBody.get('title'), 'Turbo Title');
    assert.strictEqual(turboBody.get('desp'), 'Hello Turbo');

    // 4. Legacy ServerChan (SCU) backward compatibility
    await noticeServerChan({
      token: LEGACY_KEY,
      title: 'Legacy Title',
      content: 'Hello Legacy',
    });
    assert.strictEqual(calls.length, 4);
    assert.strictEqual(
      calls[3].url,
      `https://sc.ftqq.com/${LEGACY_KEY}.send`,
    );
    const legacyBody = new URLSearchParams(calls[3].data);
    assert.strictEqual(legacyBody.get('text'), 'Legacy Title');
    assert.strictEqual(legacyBody.get('desp'), 'Hello Legacy');

    // 5. Through notice('serverchan', ...) and notice('serverchain', ...)
    await notice('serverchan', {
      token: MAX_KEY,
      content: 'Default title line\nBody line',
    });
    assert.strictEqual(calls.length, 5);
    assert.strictEqual(
      calls[4].url,
      `https://12345.max.ft07.com/${MAX_KEY}.send`,
    );
    const autoTitleBody = new URLSearchParams(calls[4].data);
    assert.strictEqual(autoTitleBody.get('title'), 'Default title line');
    assert.strictEqual(autoTitleBody.get('desp'), 'Default title line\nBody line');

    // 6. UID boundary (1 digit and 20 digits) & serverchain alias
    const maxKey20 = 'scx-12345678901234567890-AbCd';
    await notice('serverchain', {
      token: maxKey20,
      title: 'Boundary',
      content: '20-digit uid',
    });
    assert.strictEqual(calls.length, 6);
    assert.strictEqual(
      calls[5].url,
      `https://12345678901234567890.max.ft07.com/${maxKey20}.send`,
    );

    await noticeServerChan({
      token: 'scx-1-X',
      title: 'Min UID',
      content: '1-digit uid',
    });
    assert.strictEqual(calls.length, 7);
    assert.strictEqual(calls[6].url, 'https://1.max.ft07.com/scx-1-X.send');
  });
}

async function testInvalidKeys() {
  const invalidMaxKeys = [
    'scx-0-abc',
    'scx-abc-def',
    'scx-1-',
    'scx-1',
    'scx-123456789012345678901-abc',
  ];
  const invalidSc3Keys = ['sctpabc', 'sctp12345'];

  await withMockedAxiosPost(async (calls) => {
    await invalidMaxKeys.reduce(
      (chain, badKey) => chain.then(async () => {
        await assert.rejects(
          () => noticeServerChan({ token: badKey, content: 'test' }),
          (err: Error) => {
            assert.ok(err instanceof Error);
            assert.strictEqual(
              err.message.includes(badKey),
              false,
              'error message must not leak sendkey',
            );
            assert.strictEqual(
              err.message.includes('ft07.com'),
              false,
              'error message must not leak URL',
            );
            return true;
          },
        );
        const wrapped = await notice('serverchan', { token: badKey, content: 'test' });
        assert.ok(wrapped.error instanceof Error);
        assert.strictEqual(wrapped.error.message.includes(badKey), false);
      }),
      Promise.resolve(),
    );

    await invalidSc3Keys.reduce(
      (chain, badKey) => chain.then(async () => {
        await assert.rejects(
          () => noticeServerChan({ token: badKey, content: 'test' }),
          (err: Error) => {
            assert.ok(err instanceof Error);
            assert.strictEqual(err.message.includes(badKey), false);
            return true;
          },
        );
      }),
      Promise.resolve(),
    );

    // Must reject whitespace-only token without calling axios
    await assert.rejects(
      () => noticeServerChan({ token: '   ', content: 'test' }),
      /token is required/,
    );

    // Strictly zero fallback HTTP requests for any invalid key
    assert.strictEqual(calls.length, 0);
  });
}

async function testLocalHttpServerDelivery() {
  let receivedMethod = '';
  let receivedPath = '';
  let receivedContentType = '';
  let receivedBody = '';

  const server = http.createServer((req, res) => {
    receivedMethod = req.method || '';
    receivedPath = req.url || '';
    receivedContentType = req.headers['content-type'] || '';
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      receivedBody = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, message: '', data: { pushid: 'srv-1' } }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const originalPost = axios.post;
  let requestedHost = '';
  axios.post = ((url: string, data?: any, config?: AxiosRequestConfig) => {
    const parsed = new URL(url);
    requestedHost = parsed.host;
    return originalPost.call(axios, `${baseUrl}${parsed.pathname}`, data, config);
  }) as typeof axios.post;

  try {
    const result = await noticeServerChan({
      token: MAX_KEY,
      title: 'Live Test',
      content: '**Markdown** body',
    });
    assert.strictEqual(requestedHost, '12345.max.ft07.com');
    assert.strictEqual(receivedMethod, 'POST');
    assert.strictEqual(receivedPath, `/${MAX_KEY}.send`);
    assert.ok(receivedContentType.includes('application/x-www-form-urlencoded'));
    const parsedBody = new URLSearchParams(receivedBody);
    assert.strictEqual(parsedBody.get('title'), 'Live Test');
    assert.strictEqual(parsedBody.get('desp'), '**Markdown** body');
    assert.deepStrictEqual(result, {
      code: 0,
      message: '',
      data: { pushid: 'srv-1' },
    });
  } finally {
    axios.post = originalPost;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

async function main() {
  await testRouting();
  await testInvalidKeys();
  await testLocalHttpServerDelivery();
  console.log('All ServerChan tests passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
