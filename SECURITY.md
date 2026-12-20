# Security Policy

## Scope

`hyperliquid-live-chart` is a read-only local web application that consumes public Hyperliquid market data via `@siebly/hyperliquid-api`. It does not request, store, or transmit private keys, API secrets, or wallet credentials.

## Best Practices When Extending

If you fork this project to add authenticated endpoints or order execution:

- Use a dedicated Hyperliquid API (agent) wallet with zero withdrawal permissions and minimum required trading privileges.
- Keep signing keys strictly on the server side; never expose secrets to browser code.
- If you combine this starter with centralised exchange APIs, restrict every API key with strict IP whitelists and minimum-privilege permissions.

## Reporting a Vulnerability

Please report security issues via [GitHub Security Advisories](https://github.com/harbourlark/hyperliquid-live-chart/security/advisories/new) or open an issue without disclosing sensitive exploit details publicly.
