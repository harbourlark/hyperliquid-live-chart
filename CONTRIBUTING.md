# Contributing

Contributions and bug reports are welcome.

## Local Development

Requires Node.js 20+.

```bash
npm install
npm run typecheck
npm run build
npm run smoke
```

## Guidelines

- Keep the frontend zero-bundler (`public/index.html`) and keep all exchange REST/WebSocket calls inside `@siebly/hyperliquid-api` (do not hardcode exchange API or WebSocket URLs).
- Reuse exported TypeScript types from `@siebly/hyperliquid-api` where available.
- Keep pull requests focused and verify `npm run typecheck && npm run build && npm run smoke` passes before opening a PR.
