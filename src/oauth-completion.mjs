export function sendOAuthCompletion(response, clientId) {
  const url = new URL('https://zenmux.ai/platform/oauth-completed');
  url.searchParams.set('clientId', clientId);
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; frame-src https://zenmux.ai; style-src 'unsafe-inline'",
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  });
  response.end(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ZenMux connected</title>
<style>html,body,iframe{width:100%;height:100%;margin:0;border:0}body{overflow:hidden}iframe{display:block}</style>
</head>
<body><iframe src="${url.href}" title="ZenMux login completed" referrerpolicy="no-referrer"></iframe></body>
</html>`);
}
