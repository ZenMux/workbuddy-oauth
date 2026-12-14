// Submit once. Poll the read-only resource so a slow image provider cannot
// cause WorkBuddy to replay a billable tool invocation on timeout.
async function read(app, uri) {
  const fetchResource = () => app.readServerResource({ uri }, { timeout: 30000 });
  let response;
  try { response = await fetchResource(); }
  catch {
    // WorkBuddy can replace the MCP connection while a job is running.
    // Only the read is safe to repeat.
    await new Promise(resolve => setTimeout(resolve, 700));
    response = await fetchResource();
  }
  const resource = response.contents.find(item => item.uri === uri);
  if (!resource) throw new Error('Image resource unavailable.');
  return resource;
}

export async function generate(app, args) {
  const started = await app.callServerTool({
    name: 'zenmux_image_generate',
    arguments: args,
  }, { timeout: 60000 });
  if (started.isError) return started;
  const uri = started.structuredContent?.jobUri;
  if (!uri?.startsWith('zenmux-image://jobs/')) throw new Error('Missing image job.');
  const deadline = Date.now() + 330000;
  while (Date.now() < deadline) {
    const { results } = JSON.parse((await read(app, uri)).text);
    if (!results) {
      await new Promise(resolve => setTimeout(resolve, 1800));
      continue;
    }
    for (const result of results) {
      const images = [];
      for (const item of result.images) {
        if (!item.uri.startsWith(uri + '/')) throw new Error('Unrecognized image URI.');
        const file = await read(app, item.uri);
        if (!file.blob || file.mimeType !== item.mimeType) throw new Error('Invalid image resource.');
        images.push({ mimeType: item.mimeType, data: file.blob });
      }
      result.images = images;
    }
    return { structuredContent: { results } };
  }
  throw new Error('Image request timed out.');
}
