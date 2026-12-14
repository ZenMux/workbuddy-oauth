import { apiBaseUrl } from './gateway.mjs';
import { expireAccessToken } from './oauth.mjs';
import { createOAuthTransport } from './oauth-network.mjs';
import { ImageApiError, imageModelId, imageToken, vertexBaseUrl } from './image-catalog.mjs';

export { ImageApiError };
export { checkedImage, decodeImage, maxReference, maxOutput };

const maxReference = 8 * 1024 * 1024;
const maxOutput = 24 * 1024 * 1024;
const maxResponse = Math.ceil(maxOutput * 4 / 3) + 1024 * 1024;
const supportedTypes = ['image/png', 'image/jpeg', 'image/webp'];

function invalidImage() {
  return new ImageApiError('INVALID_IMAGE', 'Use a valid PNG, JPEG or WebP image within the size limit.');
}

// Read only the header to cap decoded pixels before handing a file to the WebView.
function dimensions(bytes) {
  if (bytes.length >= 33 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a &&
      bytes.toString('latin1', 12, 16) === 'IHDR') {
    return ['image/png', bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  if (bytes.length >= 12 && bytes.readUInt16BE(0) === 0xffd8) {
    let offset = 2;
    while (offset + 9 < bytes.length && bytes[offset] === 0xff) {
      const marker = bytes[offset + 1];
      if (marker === 0xff) { offset++; continue; }
      if (marker === 0xda || marker === 0xd9) break;
      const length = bytes.readUInt16BE(offset + 2);
      if (length < 2 || offset + 2 + length > bytes.length) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return ['image/jpeg', bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5)];
      }
      offset += 2 + length;
    }
  }
  if (bytes.length >= 30 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    switch (bytes.toString('latin1', 12, 16)) {
      case 'VP8X': return ['image/webp', bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
      case 'VP8 ': return ['image/webp', bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
      case 'VP8L': {
        const size = bytes.readUInt32LE(21);
        return ['image/webp', (size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1];
      }
    }
  }
  throw invalidImage();
}

function checkedImage(bytes, mimeType) {
  const [actual, width, height] = dimensions(bytes);
  if (!width || !height || width > 16384 || height > 16384 || width * height > 8192 * 8192 ||
      (mimeType && mimeType !== actual)) throw invalidImage();
  return { mimeType: actual, data: bytes.toString('base64') };
}

function decodeImage(data, type, limit) {
  if (typeof data !== 'string' || data.length > 4 * Math.ceil(limit / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw invalidImage();
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > limit) throw invalidImage();
  const result = checkedImage(bytes, type);
  if (data !== result.data && data !== result.data.replace(/=+$/, '')) throw invalidImage();
  return result;
}

function validate(model, input) {
  if (!input || typeof input !== 'object' || typeof model?.id !== 'string' || !imageModelId.test(model.id) ||
      !['images', 'imagen', 'gemini'].includes(model.protocol)) {
    throw new ImageApiError('INVALID_INPUT', 'Select a supported image model.');
  }
  const { prompt, count = 1, reference } = input;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000) {
    throw new ImageApiError('INVALID_INPUT', 'Enter a prompt of up to 32,000 characters.');
  }
  if (!Number.isInteger(count) || count < 1 || count > 4) {
    throw new ImageApiError('INVALID_INPUT', 'Choose a count from 1 to 4.');
  }
  for (const [field, choices] of [['size', model.sizes], ['aspectRatio', model.aspectRatios], ['quality', model.qualities]]) {
    const value = input[field];
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || !Array.isArray(choices) || !choices.includes(value)) {
      throw new ImageApiError('UNSUPPORTED_OPTION', 'The selected image model does not support this setting.');
    }
  }
  if (reference != null) {
    if (!model.supportsEdit) throw new ImageApiError('UNSUPPORTED_OPTION', 'Select an image model that accepts references.');
    if (!supportedTypes.includes(reference.mimeType)) throw invalidImage();
    decodeImage(reference.data, reference.mimeType, maxReference);
  } else if (model.supportsGenerate === false) {
    throw new ImageApiError('UNSUPPORTED_OPTION', 'This model needs a reference image.');
  }
}

// One output per call also works for models that ignore or reject batch sizes.
function imageRequest(env, model, { prompt, size, aspectRatio, quality, reference }) {
  const text = prompt.trim();
  if (model.protocol === 'images') {
    const body = { model: model.id, prompt: text };
    if (size) body.size = size;
    if (quality) body.quality = quality;
    if (!model.id.startsWith('openai/gpt-image')) body.response_format = 'b64_json';
    if (reference) body.images = [{ image_url: `data:${reference.mimeType};base64,${reference.data}` }];
    const path = reference ? '/images/edits' : '/images/generations';
    return { url: apiBaseUrl(env) + path, body };
  }

  const [provider, name] = model.id.split('/');
  const url = `${vertexBaseUrl(env)}/v1/publishers/${provider}/models/${name}`;
  if (model.protocol === 'gemini') {
    const parts = [{ text }];
    if (reference) parts.push({ inlineData: { mimeType: reference.mimeType, data: reference.data } });
    const generationConfig = { responseModalities: ['TEXT', 'IMAGE'] };
    if (size || aspectRatio) {
      generationConfig.imageConfig = { imageSize: size || undefined, aspectRatio: aspectRatio || undefined };
    }
    return {
      url: url + ':generateContent',
      body: { contents: [{ role: 'user', parts }], generationConfig },
    };
  }

  const instance = { prompt: text };
  const parameters = { sampleCount: 1 };
  if (reference) {
    instance.referenceImages = [{
      referenceType: 'REFERENCE_TYPE_RAW',
      referenceId: 1,
      referenceImage: { bytesBase64Encoded: reference.data, mimeType: reference.mimeType },
    }];
  }
  if (size) {
    if (model.id.startsWith('openai/')) parameters.imageSize = size;
    else parameters.sampleImageSize = size;
  }
  if (aspectRatio) parameters.aspectRatio = aspectRatio;
  if (quality) parameters.quality = quality;
  return { url: url + ':predict', body: { instances: [instance], parameters } };
}

async function readLimited(response, limit) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw invalidImage();
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > limit) throw invalidImage();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

// Some providers return signed URLs despite a request for base64. Only retrieve
// images from recognized media hosts, without forwarding any OAuth headers.
async function downloadImage(value, fetchImpl, signal) {
  const url = URL.parse(value);
  const trusted = ['zenmux.ai', 'zenmux.dev', 'cdn.marmot-cloud.com', 'storage.googleapis.com',
    'minimax.io', 'minimaxi.com', 'bfl.ai'];
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
      !trusted.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) {
    throw new ImageApiError('NO_IMAGE', 'The provider returned an unsupported image URL.');
  }
  const response = await fetchImpl(url.href, { method: 'GET', redirect: 'error', signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ImageApiError('NO_IMAGE', 'Could not download the generated image.', response.status);
  }
  const mimeType = response.headers.get('content-type')?.split(';')[0].trim();
  if (mimeType && mimeType !== 'application/octet-stream' && !supportedTypes.includes(mimeType)) {
    await response.body?.cancel();
    throw invalidImage();
  }
  return checkedImage(await readLimited(response, maxOutput), mimeType === 'application/octet-stream' ? undefined : mimeType);
}

async function readImage(response, protocol, fetchImpl, signal) {
  const bytes = await readLimited(response, maxResponse);
  let result;
  try { result = JSON.parse(bytes.toString('utf8')); }
  catch { throw new ImageApiError('NO_IMAGE', 'Invalid image service response.'); }
  let data, url, mimeType;
  if (protocol === 'images') {
    const item = result?.data?.[0];
    data = item?.b64_json;
    url = item?.url;
  } else if (protocol === 'imagen') {
    const item = result?.predictions?.[0];
    data = item?.bytesBase64Encoded;
    mimeType = item?.mimeType;
    url = item?.gcsUri;
  } else {
    const parts = result?.candidates?.[0]?.content?.parts;
    const part = Array.isArray(parts) && parts.find(item => !item?.thought && (item?.inlineData || item?.inline_data));
    const inline = part?.inlineData || part?.inline_data;
    data = inline?.data;
    mimeType = inline?.mimeType || inline?.mime_type;
  }
  if (data) return decodeImage(data, mimeType, maxOutput);
  if (url) return downloadImage(url, fetchImpl, signal);
  throw new ImageApiError('NO_IMAGE', 'No image was returned. Check the prompt and selected model.');
}

export async function generateImages(env, model, input = {}, options = {}) {
  validate(model, input);
  const request = imageRequest(env, model, input);
  const body = JSON.stringify(request.body);
  const transport = options.fetch ? null : createOAuthTransport(env);
  const fetchImpl = options.fetch || transport.fetch;
  const images = [];
  try {
    for (let i = 0; i < (input.count ?? 1); i++) {
      options.signal?.throwIfAborted();
      const token = await imageToken(env, options);
      const timeout = AbortSignal.timeout(options.timeoutMs ?? 180000);
      const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
      const response = await fetchImpl(request.url, {
        method: 'POST', body, redirect: 'error', signal,
        headers: { authorization: 'Bearer ' + token, 'X-Title': 'workbuddy', 'content-type': 'application/json' },
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) {
          const expire = options.expireAccessToken || expireAccessToken;
          await expire(env, token).catch(() => {});
          throw new ImageApiError('AUTH_REQUIRED', 'ZenMux authorization expired.', 401);
        }
        throw new ImageApiError('HTTP_ERROR', `Image request failed (HTTP ${response.status}).`, response.status);
      }
      images.push(await readImage(response, model.protocol, fetchImpl, signal));
    }
  } catch (error) {
    // Never replay a generation after an ambiguous response or lose paid results.
    if (images.length) return images;
    if (error instanceof ImageApiError) throw error;
    if (error?.name === 'TimeoutError') throw new ImageApiError('TIMEOUT', 'Image generation timed out.');
    if (options.signal?.aborted) throw new ImageApiError('CANCELLED', 'Image generation was cancelled.');
    throw new ImageApiError('NETWORK_ERROR', 'Could not reach the image service.');
  } finally {
    await transport?.close();
  }
  return images;
}
