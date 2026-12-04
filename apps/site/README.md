# Virtool.ca website

The product [website](https://www.virtool.ca) for Virtool. It uses
[Astro](https://docs.astro.build) and lives in the monorepo as the
`@virtool/site` workspace package.

## Configuration

The site has one optional build-time environment variable. It doesn't use the
Virtool service `_FILE` convention.

| Variable | Type | Default | Use |
| --- | --- | --- | --- |
| `GITHUB_TOKEN` | String | Unset | Authenticate GitHub API requests that load release data, increasing the API rate limit. |

## Commands

Run all commands from the monorepo root.

| Command                                       | Action                                         |
| :-------------------------------------------- | :--------------------------------------------- |
| `pnpm install`                                | Install dependencies (whole monorepo)          |
| `pnpm --filter @virtool/site dev`             | Start the local dev server                     |
| `pnpm --filter @virtool/site build`           | Build the production site to `apps/site/dist/` |
| `pnpm --filter @virtool/site preview`         | Build, then preview locally with Wrangler      |
| `pnpm --filter @virtool/site test`            | Run the Vitest suite                           |
| `pnpm --filter @virtool/site format`          | Format the Markdown and MDX content            |
| `pnpm --filter @virtool/site format:check`    | Find content that is not formatted             |
| `pnpm --filter @virtool/site run deploy`      | Build and deploy to Cloudflare Workers         |
| `pnpm --filter @virtool/site astro -- --help` | Run the Astro command-line tool                |

## Changelog

The `/changelog` page lists all `virtool` releases, newest first. Each release
has a page at `/changelog/<version>`. This link does not change, so the web app
uses it. The build reads the releases from the web app changelog, which Knope
generates, so the pages need no separate content.

## Search

The docs and the changelog each have a search at the top of their sidebar. The
docs search finds only docs pages. The changelog search finds only release
pages, and it does not find maintenance notes. The build makes the search index after Astro
finishes, so the dev server has no search. Use `preview` to test it.

## Blog

The `/blog` page lists all posts, newest first, and its sidebar lists them by
year with their dates. Each post is at `/blog/<slug>`. Old `/posts` URLs
redirect to `/blog`. The slug comes from the file name, and the web app links to
posts by slug, so do not rename a post after it is published.

A `release` post names a pull request. The build gets the version and date from
the `virtool` release that contains it, and hides the post if no release
contains it. The dev server shows these posts first, marked "Unreleased." A `research` post has no release, and its author gives the date.

`/blog/index.json` lists each released post with its slug, version, release
date, title, summary, and the URL and alt text of its first image. The web app
reads it from the browser, so the file has `Access-Control-Allow-Origin: *`.
Keep its fields compatible, because web app releases that are already deployed
read it. The build fails if a released post has no image.

See [Posts](../../CONTRIBUTING.md#posts) for how to write a post.

## Maintenance page

`https://www.virtool.ca/maintenance.htm` is a self-contained page for the Azure
Application Gateway in front of Virtool. Set it as the gateway's custom error
page for 502 and 503. The gateway then shows it when Virtool is stopped for
maintenance or is down. The page uses `.htm` because Cloudflare redirects
`.html` URLs, and the gateway needs a 200 response.

## Deployment

GitHub Actions publishes the site from the latest `virtool` release, not from
`main`. A site change goes live with the next release. See
[Site](../../docs/ci.md#site) in the CI documentation.
