# Conventions
- Pure functions, immutable inputs (return new objects).
- Errors: throw `CartError` with a clear message.
- Imports use explicit `.ts` extensions.
- Tests: `node:test` + `node:assert/strict`, one `describe` per exported function.
