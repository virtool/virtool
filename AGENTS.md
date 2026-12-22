# Virtool

`CLAUDE.md` is a symlink to this file. Edit `AGENTS.md`. Never write to
`CLAUDE.md` directly.

This is a pnpm monorepo. Use `pnpm` for all install, run, and exec commands.
never `npm` or `bun`.

## Apps

| App                                                                | Purpose                                                                                               |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| [`@virtool/web`](apps/web/README.md)                               | The Virtool web app.                                                                                  |
| [`@virtool/site`](apps/site/README.md)                             | The product website at [virtool.ca](https://www.virtool.ca).                                          |
| [`@virtool/dev`](apps/dev/README.md)                               | Local worktree environments and workflow scheduling.                                                  |
| [`@virtool/dev-tools`](apps/dev-tools/README.md)                   | Development commands that act on one environment's data.                                              |
| [`@virtool/internal`](apps/internal/README.md)                     | One image for the jobs API, task runner, migrations, data migrations, and authentication remediation. |
| [`@virtool/create-sample`](apps/create-sample/README.md)           | Creates a sample from uploaded FASTQ files.                                                           |
| [`@virtool/create-subtraction`](apps/create-subtraction/README.md) | Creates a subtraction from an uploaded FASTA.                                                         |
| [`@virtool/pathoscope`](apps/pathoscope/README.md)                 | Quantifies known viruses in a sample.                                                                 |
| [`@virtool/nuvs`](apps/nuvs/README.md)                             | Finds viruses absent from the reference.                                                              |

## Packages

`packages/` holds shared workspace libraries and two Rust crates represented as
private workspaces so image affected-detection can follow their consumers.
Apps bundle; packages stay source. Don't give a package a `dist` build, because
each consumer would then need a rebuild to see a change. Keep
`moduleResolution: "Bundler"` in the shared TypeScript configurations, because
`node16` doesn't follow an `exports` map to a `.ts` file.

| Package                                                 | Purpose                                                 |
| ------------------------------------------------------- | ------------------------------------------------------- |
| [`@virtool/archive`](packages/archive/README.md)        | Tar, gzip, and zip utilities.                           |
| [`@virtool/bio`](packages/bio/README.md)                | Sequence utilities and workflow text parsers.           |
| [`@virtool/changelog`](packages/changelog/README.md)    | Release posts, post schema, and changelog parser.       |
| [`@virtool/contracts`](packages/contracts/README.md)    | Shared wire shapes and isolated server-only helpers.    |
| [`@virtool/data`](packages/data/README.md)              | Server-only Drizzle schema mirror and Postgres queries. |
| [`@virtool/env`](packages/env/README.md)                | File-backed environment variable resolution.            |
| [`@virtool/logger`](packages/logger/README.md)          | Shared pino configuration.                              |
| `@virtool/image-build`                                  | `docker buildx bake` graph for shipped images.          |
| [`@virtool/ncbi`](packages/ncbi/README.md)              | NCBI Nucleotide and Taxonomy client.                    |
| [`@virtool/sentry`](packages/sentry/README.md)          | Shared browser and server Sentry wiring.                |
| [`@virtool/service`](packages/service/README.md)        | Shared lifecycle utilities for long-lived services.     |
| [`@virtool/sqlite`](packages/sqlite/README.md)          | Reference-index SQLite schema, reader, and writer.      |
| [`@virtool/storage`](packages/storage/README.md)        | Server-only streaming object storage.                   |
| `@virtool/tsconfig`                                     | Shared TypeScript configurations.                       |
| [`@virtool/workflow`](packages/workflow/README.md)      | Workflow runtime and testing harness.                   |
| `@virtool/workflow-tools`                               | Shared native-tool Docker build stages.                 |
| [`pathoscope-core`](packages/pathoscope-core/README.md) | Rust implementation of Pathoscope reassignment.         |
| [`quality-core`](packages/quality-core/README.md)       | Rust implementation of sample quality statistics.       |

## Rules

- No app may import another app's source.
- Run development servers through `vtd`, not directly on the
  host. See [dev/README.md](dev/README.md).

## Tooling

### Commands (from repo root)

| Task                  | Command                                                                                |
| --------------------- | -------------------------------------------------------------------------------------- |
| Install               | `pnpm install`                                                                         |
| Typecheck             | `pnpm typecheck`                                                                       |
| Lint + format         | `pnpm check`                                                                           |
| Format only           | `pnpm format`                                                                          |
| Dead-code scan        | `pnpm knip`                                                                            |
| Build                 | `pnpm build`                                                                           |
| Test (all packages)   | `pnpm test`                                                                            |
| Test (watch, web app) | `pnpm --filter @virtool/web test:watch`                                                |
| Test (one file)       | `TZ=UTC pnpm --filter @virtool/web exec vitest run <path>`                             |
| Rust crates           | `cargo test` / `cargo fmt` (in `packages/pathoscope-core` and `packages/quality-core`) |

Every shipped app owns `apps/<name>/Dockerfile`. Each app builds inside Docker:
shared stages in `packages/image-build/Dockerfile` install, build, and
`pnpm deploy` it, and the app Dockerfile copies the result. CI derives affected
images from the pnpm workspace graph, so every non-package image input must be
represented by a private workspace dependency. Shared native tools live in
`packages/workflow-tools/Dockerfile` and are linked to app builds by
`packages/image-build/docker-bake.hcl`.

Keep runtime stages on `node:24-bookworm-slim`, pinned by digest, and set
`NODE_ENV="production"` in each one. Workflow tools are glibc-linked, so don't
add an Alpine stage. Give each bioinformatics tool its own independent build
stage so a target builds only the tools it uses. When adding a tool, inspect
the pinned entry point and install every runtime interpreter and shared library
it needs; a missing interpreter doesn't fail the image build and surfaces only
when the workflow runs.

### When to run checks

- Route changes: run `pnpm --filter @virtool/web build` before type-checking.
  This regenerates the checked-in `apps/web/src/routeTree.gen.ts`; commit it if
  changed. Never use `tsr generate`.
- Test changes: run the affected file with
  `TZ=UTC pnpm --filter @virtool/web exec vitest run <path>`.
- Before committing: run `pnpm check`, `pnpm typecheck`, and `pnpm knip`.
- Run the full test suite only when asked or for cross-cutting changes.
- Keep no dead code. Wire up or delete unused exports; tag intentionally public,
  uncalled exports with `@public`; remove `export` from file-local symbols.

## Client

Client code is server-rendered and compiled with React Compiler. Keep render
pure: don't read browser globals, clocks, randomness, locale, or mutable
module state during render. Use `useSyncExternalStore` with a cached server
snapshot for ambient browser state and `ClientOnly` for measured subtrees.

Use aliases across directories and `@server/*` for every client-to-server
import. When adding a feature alias, add it to the server
`noRestrictedImports` list. Keep server-only and native dependencies out of
the browser graph.

Follow the client conventions in
[apps/web/README.md](apps/web/README.md#client).

## Server

Web-specific server conventions live in
[apps/web/README.md](apps/web/README.md#server). Keep these
repository-wide rules in view:

- Server features flow `functions.ts` → optional `service.ts` → `data.ts`.
  Framework-free persistence code belongs in `@virtool/data`; app composition
  and transport boundaries stay in the app.
- The data function that commits a change publishes its client events, after the
  transaction commits. Server functions don't publish client events.
- Server functions use POST. A Biome plugin rejects every other method,
  because web application firewalls block JSON in query strings.
- Shared wire shapes belong in `@virtool/contracts` and are imported directly.
  Shape and narrow values at the publishing boundary. Timestamps cross wires as
  `Date`; raw JSON schemas use the shared `Timestamp`.
- Virtool-owned environment variables use the `VT_` prefix, and every configured
  key supports a file-backed variant. Follow [the shared environment
configuration pattern](docs/env.md).
- Server code logs through `@virtool/logger`, with structured fields first and
  a stable message second. Data functions receive a `Logger`; apps own logger
  construction and optional Sentry forwarding. See
  [packages/logger/README.md](packages/logger/README.md).
- Each long-lived service owns its Prometheus registry and token-gated
  `/metrics` endpoint. Keep labels bounded and use the shared constant-time
  bearer-token helper. See [the web metrics guide](apps/web/README.md#metrics)
  and [the internal metrics guide](apps/internal/README.md#metrics).
- Schema changes that depend on the data being in a particular state pair with
  a data migration: an audit or resumable backfill recorded in
  `data_migrations`. Register its exact SQL migration tag and start that SQL
  file with the matching key/version assertion. Bump both versions when the
  body changes what it accepts or writes. Bodies use historical SQL, not the
  moving schema mirror. See [the data migrations guide](apps/internal/README.md#paired-data-migrations).
- `apps/internal`'s `run` subcommand carries both the periodic spawner and the
  task runner. Its contracts live in code. Its operator behavior is in
  [its README](apps/internal/README.md).

## Data

### Data store: Postgres-first

The TypeScript server reads and writes Postgres only, through
`@virtool/data`. Mirror constraints exactly, use `.$defaultFn()` for columns
whose default is applied outside the database, and declare explicitly named
table-level foreign keys. Serve legacy-shaped tables without renormalizing
them.

See [the data package README](packages/data/README.md) for schema ownership.

### Files live in object storage

Stored-object keys are recorded, never reconstructed; collect them before
deleting their rows. Pass the storage backend into data functions, log
failures returned by `deleteKeys`, and use `MemoryStorage` in unit tests.
Client code must read named `import.meta.env` keys, never the whole object.

See [object storage](docs/storage.md) for configuration and operator behavior.

Third-party requests identify themselves with `USER_AGENT` from
`@virtool/contracts/userAgent`.

NCBI Nucleotide and Taxonomy requests go through `@virtool/ncbi`. It's the
only E-utilities client; see [packages/ncbi/README.md](packages/ncbi/README.md).
NCBI BLAST is a different API and stays in `@virtool/data`.

## Workflows

Every executor uses `@virtool/workflow`; the runtime stays separate from the
jobs API lifecycle and has no database access. See
[the package README](packages/workflow/README.md) for configuration and
[the job lifecycle](docs/jobs.md) for claim, ping, cancellation, failure, and
exit behaviour.

Workflow files always stream, and storage keys are recorded or minted rather
than derived. See [references](docs/references.md) for the SQLite reference
artifact.

## Code style

See [docs/code-style.md](docs/code-style.md) for rationale and examples.

### Functions

Use function declarations, not arrow functions.

### Refs

Treat `ref` as an ordinary prop; don't use `forwardRef`.

### Imports

Biome organises imports automatically. Don't manually organise or clean up
unused imports.

### Conditionals

Always use curly braces with `if`/`else`.

### Prefer `const`

Use `const` over `let`.

### Types

Use `type`, not `interface`.

### JSDoc

Give every exported `type` a one-line `/** ... */` that begins with what the
type is.

### Naming

`is`/`has`/`get` for pure reads; `check`/`validate`/`assert` for operations that
may throw. Suffix `createServerFn` exports with `Fn`; keep wrapped domain-function
names unsuffixed.

### Comments

Default to none. Comment only to explain non-obvious reasons, or to give the
contract and usage of an API that others call. Don't restate code, narrate
history, reference the current task, or name a caller. Don't cite an issue or
pull request. If an experiment settled a decision, say what won, without the
results.

### Concurrency

Put independent awaits in `Promise.all`; use `Promise.allSettled` when every
outcome is required.

## Testing

- Import Vitest APIs explicitly from `vitest`.
- Give each database test file its own `createTestDatabase()` instance.
- Use explicit `expect()` assertions, not snapshots.
- Keep each test double in one owning harness, beside the boundary it models.
- In `@virtool/web`, the file extension picks where a client test runs. A
  `.test.ts` file runs on Node and must not touch a DOM or browser global. A
  `.test.tsx` file runs in Chromium.
- Test shared code once, where it is defined. Give each caller one test that
  proves the wiring.

App and package READMEs give test commands. Test harnesses document themselves
in JSDoc.

## Process

### Documentation

Documentation lives in code as much as possible. Code is any file that can hold
a comment, including Dockerfiles and CI workflows. Markdown gives broad strokes
for operators, and sometimes for developers. Keep repository-wide rules in
`AGENTS.md`, topics that span apps in `docs/`, and app- or package-specific
documentation in that directory's `README.md`. Update documentation in the same
change as the code it describes.

Put a fact about a file that can't hold a comment, or a convention that has no
API, in the nearest code that reads or owns it. If no such code exists, put one
sentence in the owner's `README.md` or in `AGENTS.md`.

These rules apply to all Markdown except `AGENTS.md`:

- Give what operators set, see, or must do, including variables, commands,
  ports, images, and numbers. Keep these facts even if a constant also states
  them.
- Don't name source code: no source files, paths, module aliases, symbols, or
  lists of functions or endpoints. You can name apps, packages, and public entry
  points, and link to other Markdown.
- Don't repeat what code, a schema, a test, or a lint rule states. Don't justify
  a design, describe how a program is built, or write contributor how-tos. Put
  these in comments on the code. Style rationale lives in `docs/code-style.md`.
- State each fact in one file, and link to it from the others. Put a setting
  that more than one service reads in `docs/`.
- Don't record history. Use a change file. If a past event still limits
  operators, state the limit in the present tense.

Before you remove developer detail from Markdown, confirm that code states it.
If it doesn't, add the comment in the same change.

Don't point to Markdown from code, including comments, error messages, and test
messages.

Check the affected documentation when a change:

- adds, removes, or replaces a dependency listed under **Key libraries** in
  `apps/web/README.md`;
- deletes, moves, or renames a documented file or directory;
- adds or removes a top-level feature directory under `apps/web/src/`;
- changes a documented command, lint rule, convention, or API shape;
- adds an app or package, or changes its port, image, surface, commands, or
  exports.

### Git

Write commit and PR titles in sentence case, in the imperative mood, with no
prefix and no period. Keep them under 72 characters. See
[CONTRIBUTING.md](CONTRIBUTING.md) for examples.

- Each pull request that affects an image app must name that app in a change
  file, or `Knope / Check` fails. Write one with `knope document-change`. Give a
  summary and details, or the check fails. If users can't see the change, use
  the `maintenance` type, which can have only a summary. See
  [Change files](CONTRIBUTING.md#change-files) and
  [Release notes](CONTRIBUTING.md#release-notes).
- Image build inputs (`image-build`, `workflow-tools`, and the Rust crates) are
  production `dependencies` of the apps that use them, with
  `"files": ["package.json"]`. A change to one of them makes the check require
  change files for the dependent apps. The deployed image gets no extra files.
- Don't push or create PRs unless asked.
- Never amend or force-push a pushed branch. Add follow-up commits instead.
- Don't include a Test plan section in pull request descriptions or comments.
- Don't use `git -C <path>` unless necessary. It triggers permission prompts
  that aren't worth the trouble. Run git commands from the working directory
  instead.

### Linear

- **Team**: Virtool
- **Team ID**: `76cf3c46-c5d9-4df4-b457-0fc053d402f7`
- **Issue prefix**: `VIR`

#### Issue conventions

- Write issue titles in sentence case.
- Place issues in **Todo** by default; use **Backlog** only when explicitly
  asked. If an issue seems like it should be Backlog, say so and ask.
- Never assign issues to anyone.
- **Never change an issue's status.** Status is managed automatically from
  branch and PR activity. Move an issue by hand only when explicitly told to.
  The Todo-by-default rule applies only to issues you create, not ones already
  in flight.
- Label bugs as **Bug** in addition to any other labels.
- Never create new Linear labels.
