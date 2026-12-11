# Contributing to Jade

Thanks for your interest. Jade is source-available under the FSL (see [NOTICE.md](NOTICE.md)): you can read, run,
modify and self-host it, and contributions are welcome.

## Before you start

- For anything larger than a small fix, open an issue first and describe the problem and the change you have in mind.
  It saves you from building something that will not be merged.
- Security problems: do not open an issue. Follow [SECURITY.md](SECURITY.md).
- Be kind. [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) applies everywhere in this project.

## Set up

You need Node 24 and PostgreSQL 17.

```bash
npm ci
npm run dev        # http://localhost:3000, then open /setup to create the owner
```

Read [ARCHITECTURE.md](ARCHITECTURE.md) and [AGENTS.md](AGENTS.md) (commands, layout and conventions; written for
coding agents, useful for people too).

## Making a change

1. Branch from the default branch.
2. Keep the change focused. Add or update tests next to the code you change.
3. Run the checks:

   ```bash
   npm run typecheck
   npm run lint
   npm test
   npm run test:pg    # when you touch SQL, the ops engine, realtime, billing or migrations
   ```

4. If you change the API, regenerate the OpenAPI document (`npm run openapi -w @jade/api`) and update the docs in
   `apps/web/content`. If you change the schema, add a new migration (`npm run db:generate -w @jade/api`); never edit
   one that has shipped.
5. Open a pull request that says what changed, why, and how you tested it. Include screenshots for UI changes (light
   and dark, desktop and phone width), using fictional data only.

## Licensing of contributions

By submitting a contribution you agree that it is licensed under the same terms as the project
([FSL-1.1-ALv2](LICENSE.md), becoming Apache-2.0 on the change date) and that you have the right to submit it.
Contributions to `packages/jadectl` are under its MIT licence.
