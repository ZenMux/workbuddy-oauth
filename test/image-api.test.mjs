import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateImages, ImageApiError } from '../src/image-api.mjs';

const env = { ZENMUX_API_BASE_URL: 'https://models.example/api/v1' };
const reference = { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRz0AAAAASUVORK5CYII=' };
const images = { id: 'openai/gpt-image-2', protocol: 'images', supportsEdit: true, sizes: ['1024x1024'], qualities: ['high'] };
const imagen = { id: 'bfl/flux-3', protocol: 'imagen', supportsEdit: true, sizes: ['1K'], aspectRatios: ['3:4'] };
const gemini = { id: 'google/banana', protocol: 'gemini', supportsEdit: true, sizes: ['2K'], aspectRatios: ['1:1'] };
const auth = { getAccessToken: async () => ({ accessToken: 'fake-token' }) };

test('routes image generation and editing to each model API with only the relevant options', async () => {
  const cases = [
    {
      model: images, path: '/v1/images/generations',
      input: { size: '1024x1024', quality: 'high' },
      request: { model: images.id, prompt: 'Sun', size: '1024x1024', quality: 'high' },
      result: { data: [{ b64_json: reference.data }] },
    },
    {
      model: images, path: '/v1/images/edits',
      input: { reference }, request: { model: images.id, prompt: 'Sun', images: [{ image_url: 'data:image/png;base64,' + reference.data }] },
      result: { data: [{ b64_json: reference.data }] },
    },
    {
      model: imagen, path: '/vertex-ai/v1/publishers/bfl/models/flux-3:predict',
      input: { size: '1K', aspectRatio: '3:4', reference },
      request: {
        instances: [{ prompt: 'Sun', referenceImages: [{
          referenceType: 'REFERENCE_TYPE_RAW', referenceId: 1,
          referenceImage: { mimeType: 'image/png', bytesBase64Encoded: reference.data },
        }] }],
        parameters: { sampleCount: 1, sampleImageSize: '1K', aspectRatio: '3:4' },
      },
      result: { predictions: [{ mimeType: 'image/png', bytesBase64Encoded: reference.data }] },
    },
    {
      model: gemini, path: '/vertex-ai/v1/publishers/google/models/banana:generateContent',
      input: { aspectRatio: '1:1', size: '2K', reference },
      request: {
        contents: [{ role: 'user', parts: [{ text: 'Sun' }, { inlineData: reference }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '1:1', imageSize: '2K' } },
      },
      result: { candidates: [{ content: { parts: [{ text: 'Description' }, { inlineData: reference }] } }] },
    },
  ];
  for (const example of cases) {
    const outputs = await generateImages(env, example.model, { prompt: 'Sun', ...example.input }, {
      ...auth,
      async fetch(url, options) {
        assert.equal(url, 'https://models.example/api' + example.path);
        assert.equal(options.headers.authorization, 'Bearer fake-token');
        assert.equal(options.headers['X-Title'], 'workbuddy');
        assert.equal(options.redirect, 'error');
        assert.deepEqual(JSON.parse(options.body), example.request);
        return Response.json(example.result);
      },
    });
    assert.deepEqual(outputs, [reference]);
  }
});

test('generation rejects invalid inputs before authentication or inference', async () => {
  const oversized = Buffer.from(reference.data, 'base64');
  oversized.writeUInt32BE(65535, 16);
  for (const [model, input] of [
    [images, { reference: { ...reference, data: oversized.toString('base64') } }],
    [images, { count: 0 }], [images, { count: 5 }], [images, { count: '1' }],
    [gemini, { quality: 'high' }], [images, { size: '2048x2048' }], [images, { prompt: ' '.repeat(3) }],
    [images, { prompt: 'x'.repeat(32001) }], [images, { reference: { ...reference, mimeType: 'image/jpeg' } }],
    [images, { reference: { ...reference, data: 'broken' } }],
    [images, { reference: { ...reference, data: 'a'.repeat(12 * 1024 * 1024) } }],
    [{ ...images, supportsEdit: false }, { reference }], [{ ...gemini, id: 'evil/../../outside' }, {}],
  ]) {
    await assert.rejects(generateImages(env, model, { prompt: 'Sun', ...input }, {
      getAccessToken: () => assert.fail('unnecessary auth request'),
    }), error => error instanceof ImageApiError && ['INVALID_INPUT', 'UNSUPPORTED_OPTION', 'INVALID_IMAGE'].includes(error.code));
  }
});

test('a failed later request retains paid results and never retries', async () => {
  let calls = 0;
  const result = await generateImages(env, imagen, { prompt: 'Sun', count: 4 }, {
    ...auth,
    fetch: async () => ++calls === 1 ? Response.json({ predictions: [{ bytesBase64Encoded: reference.data }] }) :
      new Response('upstream failure', { status: 503 }),
  });
  assert.deepEqual(result, [reference]);
  assert.equal(calls, 2);
});

test('errors do not disclose provider or transport details and 401 expires the rejected token', async () => {
  let expired;
  await assert.rejects(generateImages(env, images, { prompt: 'Sun' }, {
    ...auth, fetch: async () => new Response('sensitive body', { status: 401 }),
    expireAccessToken: async (_, token) => { expired = token; },
  }), error => error.code === 'AUTH_REQUIRED' && error.status === 401 && !error.message.includes('sensitive'));
  assert.equal(expired, 'fake-token');
  await assert.rejects(generateImages(env, gemini, { prompt: 'Sun' }, {
    ...auth, fetch: async () => { throw new Error('secret proxy credentials'); },
  }), error => error.code === 'NETWORK_ERROR' && !error.message.includes('secret'));
});

test('rejects unsafe returned URLs and restricts credential-free downloads to image hosts', async () => {
  for (const url of ['https://127.0.0.1/secrets', 'https://minimax.io.other.example/img', 'https://x@minimax.io/image']) {
    let requests = 0;
    await assert.rejects(generateImages(env, images, { prompt: 'Sun' }, {
      ...auth, fetch: async () => { requests++; return Response.json({ data: [{ url }] }); },
    }), { code: 'NO_IMAGE' });
    assert.equal(requests, 1);
  }
  const result = await generateImages(env, images, { prompt: 'Sun' }, {
    ...auth, fetch: async (_, options) => {
      if (options.method === 'POST') return Response.json({ data: [{ url: 'https://cdn.minimax.io/test' }] });
      assert.equal(options.headers, undefined);
      assert.equal(options.redirect, 'error');
      return new Response(Buffer.from(reference.data, 'base64'), { headers: { 'content-type': reference.mimeType } });
    },
  });
  assert.deepEqual(result, [reference]);
});

test('abort prevents further calls and a fresh request emits one image for each requested output', async () => {
  let calls = 0;
  const options = {
    ...auth, fetch: async (_, { body }) => {
      calls++;
      assert.equal(JSON.parse(body).parameters.sampleCount, 1);
      return Response.json({ predictions: [{ bytesBase64Encoded: reference.data }] });
    },
  };
  await assert.rejects(generateImages(env, imagen, { prompt: 'Sun' }, {
    ...options, signal: AbortSignal.abort(),
  }), { code: 'CANCELLED' });
  assert.equal(calls, 0);
  assert.deepEqual(await generateImages(env, imagen, { prompt: 'Sun', count: 2 }, options), [reference, reference]);
  assert.equal(calls, 2);
});
